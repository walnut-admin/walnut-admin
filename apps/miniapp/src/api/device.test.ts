import { SystemEndpointRoutes } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { clearDeviceId, getDeviceId, setDeviceId } from './auth-token'
import {
  buildDeviceInitialPayload,
  ensureDeviceRegistered,
  initialDeviceAPI,
  resetDeviceManagerForTests,
} from './device'

const EXISTING = 'd1_0123456789abcdef0123456789abcdef'
const NEW_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SINGLE_ID = 'd1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const RETRY_ID = 'd1_cccccccccccccccccccccccccccccccc'

/**
 * 设备登记的可注入端口：真实调用是 `POST /system/device/initial`（服务端签发 `d1_...`），
 * 单测不启动后端，只验证「有则复用、无则登记并落 storage」的管道语义。
 */
describe('ensureDeviceRegistered', () => {
  afterEach(() => {
    clearDeviceId()
    resetDeviceManagerForTests()
  })

  it('已有 deviceId 时直接复用，不重复登记', async () => {
    setDeviceId(EXISTING)
    const initial = vi.fn()

    await expect(ensureDeviceRegistered({ initial })).resolves.toBe(EXISTING)
    expect(initial).not.toHaveBeenCalled()
  })

  it('未登记时调用 initial 并把装置 id 落 storage', async () => {
    const initial = vi.fn().mockResolvedValue({ deviceId: NEW_ID })

    await expect(ensureDeviceRegistered({ initial })).resolves.toBe(NEW_ID)
    expect(initial).toHaveBeenCalledTimes(1)
    expect(getDeviceId()).toBe(NEW_ID)
  })

  it('响应缺 deviceId 时报错且不写入坏值', async () => {
    const initial = vi.fn().mockResolvedValue({ deviceId: '' })

    // SDK 校验服务端签发值（d1_+32hex）：空串 → invalid-device-id，不落盘。
    await expect(ensureDeviceRegistered({ initial })).rejects.toMatchObject({
      code: 'invalid-device-id',
    })
    expect(getDeviceId()).toBe('')
  })

  it('并发调用单飞：两个登录入口只发一次 device/initial，共享同一 deviceId', async () => {
    let resolveInitial: (value: { deviceId: string }) => void = () => undefined
    const initial = vi.fn(
      () =>
        new Promise<{ deviceId: string }>((resolve) => {
          resolveInitial = resolve
        }),
    )

    const first = ensureDeviceRegistered({ initial })
    const second = ensureDeviceRegistered({ initial })
    // SDK 的 ensure 走串行队列（微任务）→ 等 register 真正发出后再断言单飞。
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(initial).toHaveBeenCalledTimes(1)

    resolveInitial({ deviceId: SINGLE_ID })

    await expect(Promise.all([first, second])).resolves.toEqual([SINGLE_ID, SINGLE_ID])
    expect(initial).toHaveBeenCalledTimes(1)
    expect(getDeviceId()).toBe(SINGLE_ID)
  })

  it('并发登记失败后清除单飞：下一次调用可重新登记', async () => {
    const failing = vi.fn(async () => {
      throw new Error('network down')
    })

    const [a, b] = await Promise.allSettled([
      ensureDeviceRegistered({ initial: failing }),
      ensureDeviceRegistered({ initial: failing }),
    ])
    expect(a.status).toBe('rejected')
    expect(b.status).toBe('rejected')
    expect(failing).toHaveBeenCalledTimes(1)

    const retry = vi.fn(async () => ({ deviceId: RETRY_ID }))
    await expect(ensureDeviceRegistered({ initial: retry })).resolves.toBe(RETRY_ID)
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

/**
 * 服务端 `SysDeviceDTOInitialRequest` 必填 `sr` / `vp` / `deviceInfo` / `hardwareInfo`：
 * 只发 `{ private: false }` 会在设备登记第一步 40099（登录链走不到 OPAQUE）。
 * 这里钉请求体形状；小程序的窗口尺寸来自 `wx.getWindowInfo`。
 */
describe('initialDeviceAPI 请求体（与 admin 同形）', () => {
  const runtime = globalThis as { wx?: unknown }
  const originalWx = runtime.wx

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalWx === undefined) delete runtime.wx
    else runtime.wx = originalWx
  })

  it('带 sr/vp/deviceInfo/hardwareInfo/private；sr/vp 取 wx 窗口尺寸', async () => {
    runtime.wx = { getWindowInfo: () => ({ windowHeight: 812, windowWidth: 375 }) }
    const post = vi.spyOn(httpClient, 'post').mockResolvedValue({ deviceId: 'd1_new' })

    await initialDeviceAPI()

    expect(post).toHaveBeenCalledWith({
      url: SystemEndpointRoutes.DEVICE_INITIAL,
      data: {
        sr: { height: 812, width: 375 },
        vp: { height: 812, width: 375 },
        deviceInfo: {},
        hardwareInfo: {},
        private: false,
      },
    })
  })

  it('wx.getWindowInfo 抛错 → 回落 0，但仍发完整请求体（不阻断登录前登记）', async () => {
    runtime.wx = {
      getWindowInfo: () => {
        throw new Error('unsupported')
      },
    }
    const post = vi.spyOn(httpClient, 'post').mockResolvedValue({ deviceId: 'd1_new' })

    await initialDeviceAPI()

    expect(post).toHaveBeenCalledWith({
      url: SystemEndpointRoutes.DEVICE_INITIAL,
      data: buildDeviceInitialPayload({ height: 0, width: 0 }),
    })
  })
})
