import type { Socket } from 'socket.io-client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachSocketConnectionLogging,
  buildAppSocketAuthPayload,
  buildAppSocketClientOptions,
} from '@/socket/connection'

describe('admin socket 连接选项（浏览器 websocket-only 认证）', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('认证载荷包含 token / fingerprint / language，空值归一为空串', () => {
    expect(
      buildAppSocketAuthPayload({
        token: 'at-1',
        fingerprint: 'fp-1',
        language: 'zh_CN',
      }),
    ).toEqual({ token: 'at-1', fingerprint: 'fp-1', language: 'zh_CN' })

    expect(
      buildAppSocketAuthPayload({ token: null, fingerprint: undefined, language: null }),
    ).toEqual({ token: '', fingerprint: '', language: '' })
  })

  it('只用 websocket，认证走 Socket.IO auth 回调（无 extraHeaders），且每次连接读取最新 token', () => {
    let token = 'at-1'
    const options = buildAppSocketClientOptions({
      path: '/socket',
      getToken: () => token,
      getFingerprint: () => 'fp-1',
      getLanguage: () => 'en_US',
    })

    expect(options.path).toBe('/socket')
    expect(options.withCredentials).toBe(true)
    expect(options.transports).toEqual(['websocket'])
    expect(options).not.toHaveProperty('extraHeaders')

    const firstPayloads: object[] = []
    options.auth((payload) => firstPayloads.push(payload))
    expect(firstPayloads).toEqual([{ token: 'at-1', fingerprint: 'fp-1', language: 'en_US' }])

    // token 轮换后重连：回调重新读取最新值，不复用建连瞬间的旧 AT
    token = 'at-2'
    const secondPayloads: object[] = []
    options.auth((payload) => secondPayloads.push(payload))
    expect(secondPayloads).toEqual([{ token: 'at-2', fingerprint: 'fp-1', language: 'en_US' }])
  })

  it('connect_error 记录连接失败原因（不泄露 token / 认证载荷）', () => {
    const handlers = new Map<string, (...args: any[]) => void>()
    const socket = {
      on: vi.fn((event: string, handler: (...args: any[]) => void) => {
        handlers.set(event, handler)
      }),
    } as unknown as Pick<Socket, 'on'>
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    attachSocketConnectionLogging(socket)

    expect(socket.on).toHaveBeenCalledWith('connect', expect.any(Function))
    expect(socket.on).toHaveBeenCalledWith('connect_error', expect.any(Function))

    handlers.get('connect')?.()
    expect(infoSpy).toHaveBeenCalledWith('[Socket] Connected')

    handlers.get('connect_error')?.(new Error('Invalid access token'))
    expect(errorSpy).toHaveBeenCalledWith('[Socket] Connection error: Invalid access token')
  })
})
