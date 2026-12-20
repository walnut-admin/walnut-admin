import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  clearDeviceBlockState,
  rememberDeviceBlockState,
} from '@/utils/http/business/error-flow-state'
import { createDeviceBlockGuard } from '../device-block'

/**
 * 设备页守卫：设备锁定/封禁期间任何导航都被拉回专用页。
 * 这是「40102 + deviceBanned 清会话后 Signout 的 200ms 登录跳转不会覆盖设备页」以及
 * 「封禁期间地址栏/前进后退不能绕过」的机械保证。
 */

const Stub = defineComponent({ render: () => h('div') })

function createTestRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/home', name: 'Home', component: Stub },
      { path: '/auth', name: 'Auth', component: Stub },
      { path: '/device-blocked', name: 'DeviceBlocked', component: Stub },
      { path: '/device-locked', name: 'DeviceLocked', component: Stub },
    ],
  })
  createDeviceBlockGuard(router)
  return router
}

function state(page: 'device-blocked' | 'device-locked') {
  rememberDeviceBlockState({
    page,
    code: page === 'device-blocked' ? 40607 : 40606,
    msg: '',
    returnTo: '/home',
    deviceIdMasked: null,
  })
}

describe('createDeviceBlockGuard', () => {
  it('无设备页状态：导航正常放行', async () => {
    clearDeviceBlockState()
    const router = createTestRouter()
    await router.push('/home')
    expect(router.currentRoute.value.name).toBe('Home')
    await router.push('/auth')
    expect(router.currentRoute.value.name).toBe('Auth')
  })

  it('device-blocked 状态：/auth（Signout 200ms 后的登录跳转）→ 被拦回 /device-blocked', async () => {
    clearDeviceBlockState()
    state('device-blocked')
    const router = createTestRouter()
    await router.push('/home')
    await router.push('/auth')
    expect(router.currentRoute.value.name).toBe('DeviceBlocked')
    expect(router.currentRoute.value.path).toBe('/device-blocked')
  })

  it('device-locked 状态：目标不是设备页 → 统一回 /device-locked；目标就是设备页 → 放行', async () => {
    clearDeviceBlockState()
    state('device-locked')
    const router = createTestRouter()
    await router.push('/device-locked')
    expect(router.currentRoute.value.name).toBe('DeviceLocked')
    await router.push('/home')
    expect(router.currentRoute.value.name).toBe('DeviceLocked')
  })

  it('状态页不匹配（blocked 状态跳 locked）→ 回 blocked 页', async () => {
    clearDeviceBlockState()
    state('device-blocked')
    const router = createTestRouter()
    await router.push('/device-locked')
    expect(router.currentRoute.value.name).toBe('DeviceBlocked')
  })

  it('清掉状态后恢复放行（「重新检测」/「退出登录」先清状态再导航）', async () => {
    clearDeviceBlockState()
    state('device-locked')
    const router = createTestRouter()
    await router.push('/device-locked')
    clearDeviceBlockState()
    await router.push('/home')
    expect(router.currentRoute.value.name).toBe('Home')
  })
})
