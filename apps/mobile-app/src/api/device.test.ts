import type { DeviceRegistrationPort } from './device'
import type { MobileHttpClient } from '@/http/fetch-client'
import { describe, expect, it, vi } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { buildDeviceInitialPayload, createDeviceApi, readWindowViewport } from './device'

const DEVICE_ID = `d1_${'b'.repeat(32)}`

function fakeClient(): Pick<MobileHttpClient, 'post'> {
  return { post: vi.fn() } as unknown as Pick<MobileHttpClient, 'post'>
}

function createPort(response: { deviceId: string } = { deviceId: DEVICE_ID }) {
  const initial = vi.fn(
    async (_payload: Parameters<DeviceRegistrationPort['initial']>[0]) => response,
  )
  const port: DeviceRegistrationPort = { initial }
  return { port, initial }
}

describe('buildDeviceInitialPayload', () => {
  it('包含服务端 DTO 必填的 sr / vp / deviceInfo / hardwareInfo / private', () => {
    const payload = buildDeviceInitialPayload({
      width: 390,
      height: 844,
      screenWidth: 1170,
      screenHeight: 2532,
      pixelRatio: 3,
    })

    expect(payload).toEqual({
      sr: { height: 2532, width: 1170 },
      vp: { height: 844, width: 390 },
      deviceInfo: {},
      hardwareInfo: {},
      private: false,
    })
  })

  it('window 缺失时全 0 也不抛', () => {
    const viewport = readWindowViewport()
    expect(viewport.width).toBeGreaterThanOrEqual(0)
    expect(viewport.screenWidth).toBeGreaterThanOrEqual(0)
    expect(viewport.pixelRatio).toBeGreaterThan(0)
  })
})

describe('createDeviceApi.ensureRegistered', () => {
  it('已有合法 deviceId 时直接复用，不再请求', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setDeviceId(DEVICE_ID)
    const { port, initial } = createPort()

    const api = createDeviceApi({ client: fakeClient(), store, port })

    await expect(api.ensureRegistered()).resolves.toBe(DEVICE_ID)
    expect(initial).not.toHaveBeenCalled()
  })

  it('首次登记：POST initial 后落 storage', async () => {
    const store = createSessionStore(createMemoryStorage())
    const { port, initial } = createPort()

    const api = createDeviceApi({ client: fakeClient(), store, port })

    await expect(api.ensureRegistered()).resolves.toBe(DEVICE_ID)
    expect(initial).toHaveBeenCalledTimes(1)
    expect(store.getDeviceId()).toBe(DEVICE_ID)
  })

  it('storage 里的非法 / 旧值会重新登记', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setDeviceId('legacy-fingerprint')
    const { port, initial } = createPort()

    const api = createDeviceApi({ client: fakeClient(), store, port })

    await api.ensureRegistered()
    expect(initial).toHaveBeenCalledTimes(1)
    expect(store.getDeviceId()).toBe(DEVICE_ID)
  })

  it('响应缺 deviceId / 形态不对 → 抛错且不落盘', async () => {
    const store = createSessionStore(createMemoryStorage())
    const { port } = createPort({ deviceId: 'not-a-device' })

    const api = createDeviceApi({ client: fakeClient(), store, port })

    await expect(api.ensureRegistered()).rejects.toMatchObject({ code: 'invalid-device-id' })
    expect(store.getDeviceId()).toBe('')
  })
})
