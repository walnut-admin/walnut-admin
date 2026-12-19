import { SystemEndpointRoutes } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { clearDeviceId, getDeviceId, setDeviceId } from './auth-token'
import { buildDeviceInitialPayload, ensureDeviceRegistered, initialDeviceAPI } from './device'

/**
 * 设备登记的可注入端口：真实调用是 `POST /system/device/initial`（服务端签发 `d1_...`），
 * 单测不启动后端，只验证「有则复用、无则登记并落 storage」的管道语义。
 */
describe('ensureDeviceRegistered', () => {
  afterEach(() => {
    clearDeviceId()
  })

  it('已有 deviceId 时直接复用，不重复登记', async () => {
    setDeviceId('d1_existing')
    const initial = vi.fn()

    await expect(ensureDeviceRegistered({ initial })).resolves.toBe('d1_existing')
    expect(initial).not.toHaveBeenCalled()
  })

  it('未登记时调用 initial 并把装置 id 落 storage', async () => {
    const initial = vi.fn().mockResolvedValue({ deviceId: 'd1_new' })

    await expect(ensureDeviceRegistered({ initial })).resolves.toBe('d1_new')
    expect(initial).toHaveBeenCalledTimes(1)
    expect(getDeviceId()).toBe('d1_new')
  })

  it('响应缺 deviceId 时报错且不写入坏值', async () => {
    const initial = vi.fn().mockResolvedValue({ deviceId: '' })

    await expect(ensureDeviceRegistered({ initial })).rejects.toThrow('deviceId')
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
    expect(initial).toHaveBeenCalledTimes(1)

    resolveInitial({ deviceId: 'd1_single' })

    await expect(Promise.all([first, second])).resolves.toEqual(['d1_single', 'd1_single'])
    expect(initial).toHaveBeenCalledTimes(1)
    expect(getDeviceId()).toBe('d1_single')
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

    const retry = vi.fn(async () => ({ deviceId: 'd1_retry' }))
    await expect(ensureDeviceRegistered({ initial: retry })).resolves.toBe('d1_retry')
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
