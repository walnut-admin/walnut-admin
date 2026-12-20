import { describe, expect, it } from 'vitest'
import { buildWhiteListPaths } from '../../utils/whitelist'
import {
  mainoutConst,
  mainoutDeviceBlockedRoute,
  mainoutDeviceLockedRoute,
  mainoutRoutes,
} from '../mainout'

/**
 * 40606/40607 专用设备页路由：
 * - 静态注册在 `mainoutRoutes`（刷新 /device-blocked 不 404，直接链接可打开）；
 * - `_auth:false` → 进公开白名单（未登录的登录请求撞 40607 也能落到页面）；
 * - 同一 SFC 以 `kind` prop 区分 blocked / locked 语义。
 */
describe('device-locked / device-blocked 路由', () => {
  it('路径 / 名称常量', () => {
    expect(mainoutConst.deviceBlocked).toEqual({ path: '/device-blocked', name: 'DeviceBlocked' })
    expect(mainoutConst.deviceLocked).toEqual({ path: '/device-locked', name: 'DeviceLocked' })
  })

  it('静态注册在 mainoutRoutes，_auth:false，kind prop 区分 blocked/locked', () => {
    expect(mainoutRoutes).toContain(mainoutDeviceBlockedRoute)
    expect(mainoutRoutes).toContain(mainoutDeviceLockedRoute)

    expect(mainoutDeviceBlockedRoute).toMatchObject({
      name: 'DeviceBlocked',
      path: '/device-blocked',
      props: { kind: 'blocked' },
      meta: { _auth: false },
    })
    expect(mainoutDeviceLockedRoute).toMatchObject({
      name: 'DeviceLocked',
      path: '/device-locked',
      props: { kind: 'locked' },
      meta: { _auth: false },
    })
    expect(typeof mainoutDeviceBlockedRoute.component).toBe('function')
    expect(typeof mainoutDeviceLockedRoute.component).toBe('function')
  })

  it('设备页在公开白名单中（未登录可达）；`_auth:true` 的硬编码路由不会被白名单放行', () => {
    const whiteList = buildWhiteListPaths(mainoutRoutes)
    expect(whiteList).toContain('/device-blocked')
    expect(whiteList).toContain('/device-locked')
    // 既有行为不变：`_auth:true` 的硬编码测试页仍在白名单外。
    expect(whiteList).not.toContain('/test-front-auth')
  })
})
