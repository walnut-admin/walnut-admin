/**
 * 在线用户 `app_monitor_user`（25 行）：19 个 admin 用户 + 2 个 app 用户 + 4 个匿名访客。
 * 与 `sys_device(device_id)` / `sys_user(id)` 的 join 是监控页 list 的真实取数口径：
 * deviceName / ip / browser / os / country / userName 都从这里可还原。
 */
import type { DeviceRuntime } from './devices.ts'
import { PEOPLE, personByKey, PRIMARY_DEVICE } from '../catalog.ts'
import { hex32 } from '../prng.ts'
import { atLocal, iso, minutesBefore } from '../time.ts'
import { runtimeFor } from './devices.ts'
import { monitorIdFor, userIdFor } from './helpers.ts'

type Row = Record<string, unknown>

const COLUMNS = [
  'id',
  'visitor_id',
  'user_id',
  'device_id',
  'auth',
  'focus',
  'is_left',
  'current_router',
  'first_visit_at',
  'last_active_at',
] as const

/** 匿名访客行 label（操作日志 forceQuit 引用） */
export const MONITOR_TARGETS = {
  online: 'anon:online',
  attacker: 'anon:attacker',
  history: 'anon:history',
  stale: 'anon:stale',
} as const

const ROUTER_BY_PERSON: Record<string, string> = {
  'gu.chengan': '/dashboard',
  'lin.yue': '/system/device',
  'shen.zhiyuan': '/app/monitor/user',
  'chen.hao': '/system/log/operate',
  'su.wanqing': '/system/user',
  'zhou.zimo': '/dashboard',
  'gu.nian': '/system/log/auth',
  'xu.jianing': '/app/monitor/user',
  'tang.kexin': '/system/log/operate',
  'he.siyuan': '/app/monitor/user',
  'lu.mingxuan': '/system/log/auth',
  'song.qinghe': '/system/log/operate',
  'jiang.ruoxi': '/system/user',
  'duan.chengze': '/system/user',
  'bai.lu': '/dashboard',
  'jiang.wanqing': '/dashboard',
  'xie.yunzhou': '/dashboard',
  'wen.shuyan': '/dashboard',
  'fang.yian': '/dashboard',
}

const FOCUS_PEOPLE = new Set(['lin.yue', 'xu.jianing', 'he.siyuan', 'bai.lu', 'fang.yian'])

export interface MonitorBuildResult {
  tables: { app_monitor_user: Row[] }
  columns: Record<string, readonly string[]>
}

export function buildMonitorUsers(
  anchor: Date,
  runtime: ReadonlyMap<string, DeviceRuntime>,
): MonitorBuildResult {
  const rows: Row[] = []

  // 19 个 admin 用户（温书言为离线历史会话）
  for (const [index, person] of PEOPLE.filter((p) => p.realm === 'admin').entries()) {
    const device = runtimeFor(runtime, PRIMARY_DEVICE[person.key] as string)
    const offline = person.key === 'wen.shuyan'
    const first = offline
      ? atLocal(anchor, 3, '17:20')
      : minutesBefore(anchor, 90 + ((index * 17) % 360))
    const last = offline
      ? atLocal(anchor, 3, '17:50')
      : minutesBefore(anchor, 1 + ((index * 5) % 40))
    rows.push({
      id: monitorIdFor(`user:${person.key}`),
      visitor_id: hex32(`visitor:user:${person.key}`),
      user_id: userIdFor(person.key),
      device_id: device.deviceId,
      auth: true,
      focus: !offline && FOCUS_PEOPLE.has(person.key),
      is_left: offline,
      current_router: ROUTER_BY_PERSON[person.key] as string,
      first_visit_at: iso(first),
      last_active_at: iso(last),
    })
  }

  // 2 个 app 用户（小程序 / 移动端页面）
  const appRows: Array<{
    key: string
    router: string
    focus: boolean
    firstMin: number
    lastMin: number
  }> = [
    { key: 'zhou.xin', router: '/pages/home/index', focus: true, firstMin: 76, lastMin: 8 },
    { key: 'he.yi', router: '/pages/order/list', focus: false, firstMin: 132, lastMin: 25 },
  ]
  for (const item of appRows) {
    const device = runtimeFor(runtime, PRIMARY_DEVICE[item.key] as string)
    rows.push({
      id: monitorIdFor(`user:${item.key}`),
      visitor_id: hex32(`visitor:user:${item.key}`),
      user_id: userIdFor(item.key),
      device_id: device.deviceId,
      auth: true,
      focus: item.focus,
      is_left: false,
      current_router: item.router,
      first_visit_at: iso(minutesBefore(anchor, item.firstMin)),
      last_active_at: iso(minutesBefore(anchor, item.lastMin)),
    })
  }

  // 4 个匿名访客：在线登录页 / 凌晨攻击来源 / 被强退的历史会话 / 较早离线会话
  const anon: Array<{
    label: string
    deviceKey: string
    focus: boolean
    isLeft: boolean
    router: string
    first: Date
    last: Date
  }> = [
    {
      label: MONITOR_TARGETS.online,
      deviceKey: 'visitor-iphone',
      focus: true,
      isLeft: false,
      router: '/auth/login',
      first: atLocal(anchor, 0, '21:42'),
      last: atLocal(anchor, 0, '22:20'),
    },
    {
      label: MONITOR_TARGETS.attacker,
      deviceKey: 'unknown-android',
      focus: false,
      isLeft: true,
      router: '/auth/login',
      first: atLocal(anchor, 0, '02:08'),
      last: atLocal(anchor, 0, '02:12'),
    },
    {
      label: MONITOR_TARGETS.history,
      deviceKey: 'visitor-iphone',
      focus: false,
      isLeft: true,
      router: '/auth/login',
      first: atLocal(anchor, 6, '10:35'),
      last: atLocal(anchor, 6, '10:40'),
    },
    {
      label: MONITOR_TARGETS.stale,
      deviceKey: 'visitor-iphone',
      focus: false,
      isLeft: true,
      router: '/auth/login?redirect=/dashboard',
      first: atLocal(anchor, 2, '11:00'),
      last: atLocal(anchor, 2, '11:06'),
    },
  ]
  for (const item of anon) {
    const device = runtimeFor(runtime, item.deviceKey)
    rows.push({
      id: monitorIdFor(item.label),
      visitor_id: hex32(`visitor:${item.label}`),
      user_id: null,
      device_id: device.deviceId,
      auth: false,
      focus: item.focus,
      is_left: item.isLeft,
      current_router: item.router,
      first_visit_at: iso(item.first),
      last_active_at: iso(item.last),
    })
  }

  // 防御：每一行的 user/device 引用都必须可解析（本表是 join 展示的核心）
  for (const row of rows) {
    if (row.user_id !== null && typeof row.user_id === 'string') {
      const person = PEOPLE.find((p) => userIdFor(p.key) === row.user_id)
      if (person === undefined)
        throw new Error(`app_monitor_user 引用未知用户 ${String(row.user_id)}`)
    }
    if (![...runtime.values()].some((d) => d.deviceId === row.device_id)) {
      throw new Error(`app_monitor_user 引用未知设备 ${String(row.device_id)}`)
    }
  }

  return { tables: { app_monitor_user: rows }, columns: { app_monitor_user: COLUMNS } }
}

/** 供测试：某用户的展示用设备信息（从 catalog 取，不依赖 runtime） */
export function expectedMonitorUserName(label: string): string {
  if (label.startsWith('user:')) return personByKey(label.slice(5)).userName
  return ''
}
