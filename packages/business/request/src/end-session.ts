import type {
  BusinessEvent,
  EffectPorts,
  SessionEndInput,
  SessionEndResult,
  SessionPort,
} from './types'

export interface SessionEndDeps {
  session?: SessionPort
  /** best-effort 撤服务端会话（bare / sessionLifecycle 传输，由端适配器注入）。 */
  revoke?: (input: SessionEndInput) => Promise<unknown> | unknown
  onSessionExpired?: EffectPorts['onSessionExpired']
  telemetry?: (event: BusinessEvent) => void
}

export interface SessionEndCoordinator {
  /**
   * 单飞结束会话：revoke once → clearSession once → onSessionExpired once。
   * 只有「同一会话」的并发终态请求共享一次；新会话出现后允许下一次。
   */
  end: (input: SessionEndInput) => Promise<SessionEndResult>
  isEnding: () => boolean
}

/**
 * 单飞 endSession（per-client 实例）：stale 不做事；同一会话 in-flight 复用 promise
 * （并发 40102/40121/40109 只撤一次 / 清一次 / 回调一次）；revoke 仅 revoke=true 且 best-effort；
 * clearSession 抛错仍回调；effect 抛错不影响结论。
 * 防死锁：revoke 发的请求必须带 `endSession:'none'`（否则返回 40102 会重入等待自己）。
 */
export function createSessionEndCoordinator(deps: SessionEndDeps): SessionEndCoordinator {
  let inflight: { identity: string; promise: Promise<'ended' | 'stale'> } | null = null

  const telemetry = (event: BusinessEvent) => {
    try {
      deps.telemetry?.(event)
    } catch {
      // telemetry 永远不能改变业务结论
    }
  }

  function sessionIdentity(): string {
    const session = deps.session
    if (!session) return ''
    try {
      const credentials = session.getCredentials()
      const snapshot = session.getSnapshot()
      const token = credentials.accessToken ?? ''
      if (token === '') return 'anonymous'
      return `t:${token}|v:${credentials.version}|s:${snapshot.version}`
    } catch {
      return ''
    }
  }

  return {
    isEnding() {
      return inflight !== null
    },

    async end(input: SessionEndInput): Promise<SessionEndResult> {
      const session = deps.session
      if (!session) return { ended: false, skipped: 'disabled' }
      if (input.stale === true) return { ended: false, skipped: 'stale' }

      const identity = sessionIdentity()
      if (identity === '') return { ended: false, skipped: 'disabled' }

      if (inflight && inflight.identity === identity) {
        const outcome = await inflight.promise
        return outcome === 'ended' ? { ended: true } : { ended: false, skipped: 'stale' }
      }

      const promise = (async (): Promise<'ended' | 'stale'> => {
        if (input.revoke && deps.revoke) {
          try {
            await deps.revoke(input)
            telemetry({ type: 'session', phase: 'revoked', reason: input.reason, code: input.code })
          } catch {
            // 无 RT / 离线 / 后端不可达：撤不掉也必须继续清本地，否则会卡在「已登录」假象。
          }
        }

        // revoke 是异步网络步骤：期间可能已有新登录（identity 的 token / version 变了）。
        // 迟到的旧 endSession 不得清掉 / 回调新会话；返回 stale 由调用方按「未结束」处理。
        if (sessionIdentity() !== identity) return 'stale'

        try {
          await session.clearSession(input.reason)
        } catch {
          // clearSession 抛错也保证 onSessionExpired / telemetry（try/finally 语义）。
        }

        try {
          await deps.onSessionExpired?.({
            reason: input.reason,
            ...(input.code === undefined ? {} : { code: input.code }),
            ...(input.msg === undefined ? {} : { msg: input.msg }),
            ...(input.meta === undefined ? {} : { meta: input.meta }),
          })
        } catch {
          // effect 抛错不改变业务结论
        }

        telemetry({ type: 'session', phase: 'ended', reason: input.reason, code: input.code })
        return 'ended'
      })()

      inflight = { identity, promise }
      try {
        const outcome = await promise
        return outcome === 'ended' ? { ended: true } : { ended: false, skipped: 'stale' }
      } finally {
        if (inflight?.promise === promise) inflight = null
      }
    },
  }
}
