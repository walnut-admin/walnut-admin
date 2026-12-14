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
