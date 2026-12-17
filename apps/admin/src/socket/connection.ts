import type { Socket } from 'socket.io-client'

/**
 * Socket.IO 连接选项与诊断日志的纯构造器（可单测，不依赖 store / 浏览器环境）。
 *
 * **为什么认证走 `auth` 而不是 `extraHeaders`**：浏览器原生 `WebSocket` 构造器不接受自定义
 * 请求头，`socket.io-client` 的 `extraHeaders` 只对 Node 客户端 / HTTP 长轮询生效；在
 * `transports: ['websocket']` 下 Authorization / FINGERPRINT 头会被静默丢弃，服务端握手
 * 中间件直接拒连（页面表现为 socket 永远连不上且没有报错）。`auth` 载荷由客户端编码进
 * Socket.IO CONNECT 包，浏览器与 Node 客户端都携带；服务端同时保留 header 回退以兼容
 * Node / 旧客户端。
 */
export interface IAppSocketAuthPayload {
  token: string
  fingerprint: string
  language: string
}

export interface IAppSocketAuthValues {
  token: string | null | undefined
  fingerprint: string | null | undefined
  language: string | null | undefined
}

export function buildAppSocketAuthPayload(values: IAppSocketAuthValues): IAppSocketAuthPayload {
  return {
    token: values.token ?? '',
    fingerprint: values.fingerprint ?? '',
    language: values.language ?? '',
  }
}

export interface IAppSocketClientOptionsInput {
  path: string
  /** 每次连接尝试时读取：token 轮换 / 重连时拿到最新值，不会复用建连瞬间的旧 AT */
  getToken: () => string | null | undefined
  getFingerprint: () => string | null | undefined
  getLanguage: () => string | null | undefined
}

export function buildAppSocketClientOptions(input: IAppSocketClientOptionsInput) {
  return {
    path: input.path,
    withCredentials: true,
    // 多副本 / 无 sticky LB：直接 websocket，避免 polling 握手跨实例导致 400 / 反复重连。
    transports: ['websocket'] as ['websocket'],
    auth: (callback: (data: object) => void) => {
      callback(
        buildAppSocketAuthPayload({
          token: input.getToken(),
          fingerprint: input.getFingerprint(),
          language: input.getLanguage(),
        }),
      )
    },
  }
}

/**
 * 挂载连接生命周期日志：成功只打状态，失败只打错误原因（不打印 token / 认证载荷）。
 */
export function attachSocketConnectionLogging(socket: Pick<Socket, 'on'>): void {
  socket.on('connect', () => {
    console.info('[Socket] Connected')
  })

  socket.on('connect_error', (err: Error) => {
    console.error(`[Socket] Connection error: ${err.message}`)
  })
}
