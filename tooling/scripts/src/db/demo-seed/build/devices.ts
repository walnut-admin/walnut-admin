/**
 * 设备（24）与用户设备绑定（22）：设备卡片 / 详情 / 用户监控 join 的数据来源。
 * 所有 IP 只落在 RFC 5737 文档地址段；地理位置用公开城市坐标（非真实用户轨迹）。
 */
import type { CityKey, DeviceSeed } from '../catalog.ts'
import { CITY_META, DEVICE_SEEDS, deviceByKey } from '../catalog.ts'
import { DEMO_NAMESPACE, demoDeviceId, demoId, sha256Hex } from '../prng.ts'
import { atLocal, iso, plusSeconds } from '../time.ts'
import { userDeviceIdFor, userIdFor } from './helpers.ts'

type Row = Record<string, unknown>

const DAY_MS = 24 * 60 * 60 * 1000

const COLUMNS = {
  sys_device: [
    'id',
    'device_name',
    'device_id',
    'device_info',
    'hardware_info',
    'location_info',
    'location_history',
    'sr_height',
    'sr_width',
    'vp_height',
    'vp_width',
    'ip',
    'ip_history',
    'active',
    'locked',
    'banned',
    'private',
    'geo_longitude',
    'geo_latitude',
    'risk_score',
    'created_at',
    'updated_at',
    'stale',
  ],
  sys_user_device: [
    'id',
    'device_name',
    'user_id',
    'device_id',
    'link',
    'locked',
    'last_active_at',
    'trusted',
    'trusted_expired_at',
    'created_at',
    'updated_at',
  ],
} as const

export interface DeviceRuntime {
  key: string
  name: string
  owner: string | null
  rowId: string
  deviceId: string
  ip: string
  city: CityKey
  location: string
  locationInfo: { country: string; region: string; city: string }
  os: string
  browser: string
  platform: string
  kind: DeviceSeed['kind']
  created: Date
  lastActive: Date
  updated: Date
}

export interface DevicesBuildResult {
  tables: { sys_device: Row[]; sys_user_device: Row[] }
  columns: Record<string, readonly string[]>
  runtime: Map<string, DeviceRuntime>
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 同 /24 的「历史 IP」：确定性、不与当前 IP 及 192.0.2/198.51.100/203.0.113 的 .77 撞 */
function previousIps(currentIp: string, deviceName: string): [string, string] {
  const parts = currentIp.split('.')
  const prefix = parts.slice(0, 3).join('.')
  const used = new Set([Number(parts[3]), 77, 255, 0])
  const out: string[] = []
  for (let i = 0; out.length < 2 && i < 64; i++) {
    const n =
      (Number.parseInt(sha256Hex(`${deviceName}:ip-history:${i}`).slice(0, 4), 16) % 253) + 1
    if (used.has(n)) continue
    used.add(n)
    out.push(`${prefix}.${n}`)
  }
  return [out[0] as string, out[1] as string]
}

export function buildDevices(anchor: Date): DevicesBuildResult {
  const runtime = new Map<string, DeviceRuntime>()
  const sys_device: Row[] = []
  const sys_user_device: Row[] = []
  let userDeviceIndex = 0

  for (const [index, device] of DEVICE_SEEDS.entries()) {
    const meta = CITY_META[device.city]
    const created = atLocal(anchor, device.createdDaysAgo, `10:${pad2(5 + ((index * 7) % 50))}`)
    const lastActive = atLocal(anchor, device.lastActive.daysAgo, device.lastActive.time)
    const updated = device.updatedAt
      ? atLocal(anchor, device.updatedAt.daysAgo, device.updatedAt.time)
      : plusSeconds(lastActive, 45)
    const deviceId = demoDeviceId(device.name)
    const rowId = demoId('sys_device', device.name)
    const [prev1, prev2] = previousIps(device.ip, device.name)
    const mid = new Date(Math.round((created.getTime() + lastActive.getTime()) / 2))
    const locationInfo = { country: meta.country, region: meta.region, city: meta.city }
    const locationHistory = [
      { ip: prev2, location: locationInfo, timestamp: created.getTime() },
      { ip: prev1, location: locationInfo, timestamp: mid.getTime() },
      { ip: device.ip, location: locationInfo, timestamp: lastActive.getTime() },
    ]

    sys_device.push({
      id: rowId,
      device_name: device.name,
      device_id: deviceId,
      device_info: {
        browser: device.browser,
        os: device.os,
        type: device.kind,
        platform: device.platform,
        netType: device.netType,
        isp: device.isp,
      },
      hardware_info: device.hardware,
      location_info: locationInfo,
      location_history: locationHistory,
      sr_height: device.screen[1],
      sr_width: device.screen[0],
      vp_height: device.viewport[1],
      vp_width: device.viewport[0],
      ip: device.ip,
      ip_history: [device.ip, prev1, prev2],
      active: device.active,
      locked: device.locked,
      banned: device.banned,
      private: device.private,
      geo_longitude: meta.longitude,
      geo_latitude: meta.latitude,
      risk_score: device.riskScore,
      created_at: iso(created),
      updated_at: iso(updated),
      stale: device.stale,
    })

    runtime.set(device.key, {
      key: device.key,
      name: device.name,
      owner: device.owner,
      rowId,
      deviceId,
      ip: device.ip,
      city: device.city,
      location: meta.label,
      locationInfo,
      os: device.os,
      browser: device.browser,
      platform: device.platform,
      kind: device.kind,
      created,
      lastActive,
      updated,
    })

    if (device.owner === null) continue

    let trustedExpiredAt: string | null
    if (device.trustedExpires === 'future') {
      trustedExpiredAt = iso(new Date(anchor.getTime() + (25 + (index % 20)) * DAY_MS))
    } else if (device.trustedExpires === 'expired') {
      trustedExpiredAt = iso(atLocal(anchor, 1, '18:40'))
    } else {
      trustedExpiredAt = null
    }

    sys_user_device.push({
      id: userDeviceIdFor(device.owner, device.key),
      device_name: device.name,
      user_id: userIdFor(device.owner),
      device_id: deviceId,
      link: true,
      locked: device.userDeviceLocked,
      last_active_at: iso(lastActive),
      trusted: device.trusted,
      trusted_expired_at: trustedExpiredAt,
      created_at: iso(created),
      updated_at: iso(updated),
    })
    userDeviceIndex += 1
  }

  if (userDeviceIndex !== 22) {
    throw new Error(`sys_user_device 预期 22 行（21 用户，林悦 2 台），实际 ${userDeviceIndex}`)
  }

  return { tables: { sys_device, sys_user_device }, columns: COLUMNS, runtime }
}

/** 测试/校验辅助：设备行 id 派生应与之相同 */
export function deviceRowIdByName(name: string): string {
  return demoId('sys_device', name)
}

export function expectedDeviceIdByName(name: string): string {
  return demoDeviceId(name)
}

/** 导出给其他 builder 使用的设备取值（未知 key 直接抛，避免 typo 静默） */
export function runtimeFor(
  runtime: ReadonlyMap<string, DeviceRuntime>,
  deviceKey: string,
): DeviceRuntime {
  const item = runtime.get(deviceKey)
  if (item === undefined) throw new Error(`未知设备 key：${deviceKey}`)
  return item
}

/** 设备 seed 访问（供日志 builder 取 owner 等） */
export function seedFor(deviceKey: string): DeviceSeed {
  return deviceByKey(deviceKey)
}

/** 测试用：namespace 稳定导出（不参与运行逻辑） */
export const DEVICE_NAMESPACE_FOR_TEST = DEMO_NAMESPACE
