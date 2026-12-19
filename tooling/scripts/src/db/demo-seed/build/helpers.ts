import type { CityKey } from '../catalog.ts'
import {
  DEMO_PROJECTS,
  demoEmail,
  demoPhone,
  DEVICE_SEEDS,
  deviceByKey,
  PEOPLE,
  personByKey,
} from '../catalog.ts'
/**
 * 业务主键/自然键的统一派生（builders 与校验器共用，避免两处拼 key 漂移）。
 */
import { BUILTIN_ROLE_IDS, tableSpec } from '../constants.ts'
import { demoDeviceId, demoId } from '../prng.ts'

export function activeAdminPeople(): readonly (typeof PEOPLE)[number][] {
  return PEOPLE.filter((p) => p.realm === 'admin')
}

/** 职工序号：按 PEOPLE 中 admin 域出现顺序，EMP-0001…（方以安 = 0019） */
export function employeeNoFor(personKey: string): string {
  const admin = PEOPLE.filter((p) => p.realm === 'admin')
  const index = admin.findIndex((p) => p.key === personKey)
  if (index < 0) throw new Error(`非 admin 用户没有职工号：${personKey}`)
  return `DEMO-EMP-${String(index + 1).padStart(4, '0')}`
}

export function employeeNoToId(employeeNo: string): string {
  return demoId('sys_employee', employeeNo)
}

export function employeeIdFor(personKey: string): string {
  return employeeNoToId(employeeNoFor(personKey))
}

export function userIdFor(personKey: string): string {
  return demoId('sys_user', personByKey(personKey).userName)
}

/** demo 角色 → v5；内置角色 → base seed 既有 id（不复制行） */
export function roleIdFor(roleKey: string): string {
  const builtin = (BUILTIN_ROLE_IDS as Record<string, string>)[roleKey]
  if (builtin !== undefined) return builtin
  return demoId('sys_role', roleKey)
}

export function isBuiltinRole(roleKey: string): boolean {
  return (BUILTIN_ROLE_IDS as Record<string, string>)[roleKey] !== undefined
}

export function deptIdFor(deptKey: string): string {
  return demoId('sys_dept', deptKey)
}

export function postIdFor(postKey: string): string {
  return demoId('sys_post', postKey)
}

export function deviceRowIdFor(deviceKey: string): string {
  return demoId('sys_device', deviceByKey(deviceKey).name)
}

export function deviceNaturalIdFor(deviceKey: string): string {
  return demoDeviceId(deviceByKey(deviceKey).name)
}

export function userDeviceIdFor(ownerKey: string, deviceKey: string): string {
  return demoId('sys_user_device', `${ownerKey}:${deviceByKey(deviceKey).name}`)
}

export function preferenceIdFor(personKey: string): string {
  return demoId('sys_user_preference', `pref:${personByKey(personKey).userName}`)
}

export function projectIdFor(projectKey: string): string {
  const project = DEMO_PROJECTS.find((item) => item.key === projectKey)
  if (project === undefined) throw new Error(`未知 demo 项目：${projectKey}`)
  return demoId('app_demo', project.key)
}

export function monitorIdFor(label: string): string {
  return demoId('app_monitor_user', label)
}

/** 自然键对应的表名（校验器用于报错定位） */
export function primaryKeyLabel(table: string): string {
  return tableSpec(table).primaryKey.join(', ')
}

// ---------------------------------------------------------------------------
// 人员联系信息（占位；不用于真实投递）
// ---------------------------------------------------------------------------

export function personIndex(personKey: string): number {
  const index = PEOPLE.findIndex((p) => p.key === personKey)
  if (index < 0) throw new Error(`未知演示人员：${personKey}`)
  return index + 1
}

export function personPhone(personKey: string): string {
  return demoPhone(personIndex(personKey))
}

export function personEmail(personKey: string): string {
  return demoEmail(personByKey(personKey).key)
}

// ---------------------------------------------------------------------------
// 设备位置辅助
// ---------------------------------------------------------------------------

export function deviceCity(deviceKey: string): CityKey {
  return deviceByKey(deviceKey).city
}

/** 设备归属用户 key（无主设备 → null） */
export function deviceOwner(deviceKey: string): string | null {
  return deviceByKey(deviceKey).owner
}

/** 23 台有主设备的 owner → [deviceKey…]（林悦 2 台） */
export function devicesByOwner(): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const device of DEVICE_SEEDS) {
    if (device.owner === null) continue
    const list = map.get(device.owner) ?? []
    list.push(device.key)
    map.set(device.owner, list)
  }
  return map
}
