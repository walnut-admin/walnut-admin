/**
 * `session-key-sync` 的类型面单独成文件：纯工厂与启动接线互相 import 会成环，测试也只
 * 需要这几个接口。
 */

export interface ISessionKeySyncChannel {
  postMessage: (message: unknown) => void
  close: () => void
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  removeEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
}

export type ISessionKeySyncChannelFactory = (name: string) => ISessionKeySyncChannel | null

export interface ISessionKeySyncDeps {
  /** 当前内存 / sessionStorage 里的 sessionKey；空串表示没有 */
  getSessionKey: () => string
  /** 应用来自其它标签页的 sessionKey（登录 / 刷新广播） */
  applySessionKey: (sessionKey: string) => void
  /** 收到其它标签页的登出广播：只清本地态，不得再广播 */
  onSignedOut: () => void
}

export interface ISessionKeySyncOptions {
  channelName?: string
  channelFactory?: ISessionKeySyncChannelFactory
}

export interface ISessionKeySync {
  publishSessionKey: (sessionKey: string) => void
  publishSignout: () => void
  requestSessionKey: (timeoutMs?: number) => Promise<string | null>
  dispose: () => void
}
