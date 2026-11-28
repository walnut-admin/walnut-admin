import { describe, expect, it, vi } from 'vitest'
import { SysUserDeviceService } from '../user_device.service'

/**
 * `getCurrentUserDeviceList` 的批量装配（user_device 列表 N+1 治理）。
 *
 * 判据：
 * 1) 查询次数与设备数无关：1 条列表读 + 2 条批量读（设备 / monitor），不再有逐设备
 *    点查；空列表连批量读都不发；
 * 2) 出参形状与排序与旧实现逐字一致（按 lastActiveAt 降序，同值保留列表原序）；
 * 3) 旧实现的「device 缺失 ⇒ 不取 monitor 行」门槛仍在 —— 此时 auth 必须是 undefined，
 *    即使批量读回了该设备的残留 monitor 行。
 */
interface IUserDeviceRow {
  deviceId: string
  deviceName: string | null
  locked: boolean
  lastActiveAt: Date | null
}

interface IDeviceRow {
  deviceId: string
  deviceName: string
  deviceInfo: { type?: unknown } | null
  locationInfo: { country?: unknown; region?: unknown; city?: unknown } | null
}

interface IMonitorRow {
  deviceId: string
  visitorId: string
  auth: boolean
  left: boolean
  lastActiveAt: Date
}

function at(hour: number) {
  return new Date(2026, 10, 29, hour, 0, 0)
}

function createHarness(options: {
  list: IUserDeviceRow[]
  devices?: IDeviceRow[]
  monitors?: IMonitorRow[]
}) {
  const findAllDevicesForCurrentUser = vi.fn(async () => options.list)
  const findDeviceByDeviceIds = vi.fn(async (deviceIds: string[]) => {
    const devices = options.devices ?? []
    return new Map(
      devices
        .filter((device) => deviceIds.includes(device.deviceId))
        .map((device) => [device.deviceId, device]),
    )
  })
  const findFirstByDeviceIds = vi.fn(async (deviceIds: string[]) => {
    const monitors = options.monitors ?? []
    return new Map(
      monitors
        .filter((monitor) => deviceIds.includes(monitor.deviceId))
        .map((monitor) => [monitor.deviceId, monitor]),
    )
  })

  const service = new SysUserDeviceService(
    { findAllDevicesForCurrentUser } as never,
    { findFirstByDeviceIds } as never,
    { findDeviceByDeviceIds } as never,
    {} as never,
    {} as never,
  )

  return { service, findAllDevicesForCurrentUser, findDeviceByDeviceIds, findFirstByDeviceIds }
}

describe('getCurrentUserDeviceList：批量读 + 内存装配', () => {
  it('4 台设备：固定 2 条批量读（不是 2N 条点查），出参按 lastActiveAt 降序且形状不变', async () => {
    const list: IUserDeviceRow[] = [
      { deviceId: 'd2', deviceName: 'NAME_2', locked: false, lastActiveAt: at(10) },
      { deviceId: 'd4', deviceName: 'NAME_4', locked: true, lastActiveAt: at(12) },
      { deviceId: 'd1', deviceName: 'NAME_1', locked: false, lastActiveAt: at(11) },
      { deviceId: 'd3', deviceName: 'NAME_3', locked: false, lastActiveAt: null },
    ]
    const devices: IDeviceRow[] = [
      {
        deviceId: 'd1',
        deviceName: 'PHYSICAL_1',
        deviceInfo: { type: 'desktop' },
        locationInfo: { country: 'CN', region: 'Zhejiang', city: 'Hangzhou' },
      },
      {
        deviceId: 'd2',
        deviceName: 'PHYSICAL_2',
        deviceInfo: { type: 'mobile' },
        // region === city ⇒ 去重成「国家 省」
        locationInfo: { country: 'CN', region: 'Zhejiang', city: 'Zhejiang' },
      },
      // d3 在 sys_device 没有行（旧实现的 device = null 分支）
      {
        deviceId: 'd4',
        deviceName: 'PHYSICAL_4',
        deviceInfo: {},
        locationInfo: null,
      },
    ]
    const monitors: IMonitorRow[] = [
      { deviceId: 'd1', visitorId: 'v1', auth: true, left: false, lastActiveAt: at(11) },
      { deviceId: 'd2', visitorId: 'v2', auth: false, left: true, lastActiveAt: at(10) },
      // d3 有残留 monitor 行，但 device 缺失 ⇒ auth 仍必须是 undefined（旧实现不查）
      { deviceId: 'd3', visitorId: 'v3', auth: true, left: false, lastActiveAt: at(9) },
      // d4 没有 monitor 行
    ]
    const h = createHarness({ list, devices, monitors })

    const res = await h.service.getCurrentUserDeviceList('user-1', 'd2')

    // 查询条数直接断言：1 条列表读 + 2 条批量读 = 3 条，与设备数无关
    expect(h.findAllDevicesForCurrentUser).toHaveBeenCalledExactlyOnceWith('user-1')
    expect(h.findDeviceByDeviceIds).toHaveBeenCalledExactlyOnceWith(['d2', 'd4', 'd1', 'd3'])
    expect(h.findFirstByDeviceIds).toHaveBeenCalledExactlyOnceWith(['d2', 'd4', 'd1', 'd3'])

    expect(res).toStrictEqual([
      {
        deviceId: 'd4',
        deviceName: 'NAME_4',
        locked: true,
        lastActiveAt: at(12),
        deviceType: undefined,
        current: false,
        auth: undefined,
        location: 'Unknown',
      },
      {
        deviceId: 'd1',
        deviceName: 'NAME_1',
        locked: false,
        lastActiveAt: at(11),
        deviceType: 'desktop',
        current: false,
        auth: true,
        location: 'CN Zhejiang Hangzhou',
      },
      {
        deviceId: 'd2',
        deviceName: 'NAME_2',
        locked: false,
        lastActiveAt: at(10),
        deviceType: 'mobile',
        current: true,
        auth: false,
        location: 'CN Zhejiang',
      },
      {
        deviceId: 'd3',
        deviceName: 'NAME_3',
        locked: false,
        lastActiveAt: null,
        deviceType: undefined,
        current: false,
        auth: undefined,
        location: undefined,
      },
    ])
  })

  it('空列表：返回 []，批量读一条都不发（0 设备 = 0 条查询）', async () => {
    const h = createHarness({ list: [] })

    const res = await h.service.getCurrentUserDeviceList('user-1', 'd1')

    expect(res).toStrictEqual([])
    expect(h.findAllDevicesForCurrentUser).toHaveBeenCalledOnce()
    expect(h.findDeviceByDeviceIds).not.toHaveBeenCalled()
    expect(h.findFirstByDeviceIds).not.toHaveBeenCalled()
  })

  it('列表内重复 deviceId（唯一索引下不会发生，防御）：批量读只传一次，出参逐项展开', async () => {
    const list: IUserDeviceRow[] = [
      { deviceId: 'd1', deviceName: 'A', locked: false, lastActiveAt: at(9) },
      { deviceId: 'd1', deviceName: 'B', locked: true, lastActiveAt: at(10) },
    ]
    const devices: IDeviceRow[] = [
      {
        deviceId: 'd1',
        deviceName: 'PHYSICAL_1',
        deviceInfo: { type: 'desktop' },
        locationInfo: null,
      },
    ]
    const h = createHarness({ list, devices })

    const res = await h.service.getCurrentUserDeviceList('user-1', 'd1')

    expect(h.findDeviceByDeviceIds).toHaveBeenCalledExactlyOnceWith(['d1'])
    expect(res).toHaveLength(2)
    // 排序后 B（10 点）在前、A（9 点）在后；两项拿到同一设备行（与旧循环等价）
    expect(res.map((item) => item.deviceName)).toEqual(['B', 'A'])
    expect(res.map((item) => item.deviceType)).toEqual(['desktop', 'desktop'])
  })

  it('lastActiveAt 相同：保留列表原序（Array#sort 稳定，与旧实现同一比较器）', async () => {
    const list: IUserDeviceRow[] = [
      { deviceId: 'd1', deviceName: 'A', locked: false, lastActiveAt: at(10) },
      { deviceId: 'd2', deviceName: 'B', locked: false, lastActiveAt: at(10) },
      { deviceId: 'd3', deviceName: 'C', locked: false, lastActiveAt: at(10) },
    ]
    const h = createHarness({ list })

    const res = await h.service.getCurrentUserDeviceList('user-1', 'd1')

    expect(res.map((item) => item.deviceId)).toEqual(['d1', 'd2', 'd3'])
  })
})
