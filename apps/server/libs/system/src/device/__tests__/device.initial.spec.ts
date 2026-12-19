import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { resolveDeviceInitialIdentity } from '../device-id'

/**
 * `POST /system/device/initial` 的设备 id 解析（纯函数）：
 * - 浏览器（admin-web / admin-desktop）**只认签名 cookie**，`x-device-id` header 不参与；
 * - 非浏览器（miniapp / mobile-app）没有 cookie jar：合法 `d1_...` header 且库内已有行 ⇒
 *   复用同一 deviceId，并标记「只复用不覆盖」（header 无持有证明，不写行 / 不签 cookie）；
 * - `reuseExistingRow=true` → `issueDeviceCookie:false`（R2）：不得 set 签名 DEVICE_ID cookie，
 *   否则匿名方声明 `x-client-type: miniapp` + 既有 deviceId 就能换到该设备的签名 cookie；
 * - 未知 / 非法 header ⇒ 返回「需要新签」，由 device.service 调 generateDeviceId。
 */

const COOKIE_DEVICE_ID = `d1_${'a'.repeat(32)}`
const HEADER_DEVICE_ID = `d1_${'b'.repeat(32)}`

const base = {
  cookieDeviceId: undefined,
  headerDeviceId: HEADER_DEVICE_ID,
  headerDeviceExists: true,
} satisfies Partial<Parameters<typeof resolveDeviceInitialIdentity>[0]>

describe('resolveDeviceInitialIdentity（device initial 的设备 id 判据）', () => {
  it('miniapp + 合法 header 且库内有行 → 复用 header id，且只复用不覆盖', () => {
    expect(
      resolveDeviceInitialIdentity({ ...base, declaredClientType: ClientType.MINIAPP }),
    ).toEqual({ reuseDeviceId: HEADER_DEVICE_ID, reuseExistingRow: true })
  })

  it('mobile-app 与 miniapp 同口径', () => {
    expect(
      resolveDeviceInitialIdentity({ ...base, declaredClientType: ClientType.MOBILE_APP }),
    ).toEqual({ reuseDeviceId: HEADER_DEVICE_ID, reuseExistingRow: true })
  })

  it('miniapp + 合法 header 但库内无行 → 不复用（由服务层新签）', () => {
    expect(
      resolveDeviceInitialIdentity({
        ...base,
        declaredClientType: ClientType.MINIAPP,
        headerDeviceExists: false,
      }),
    ).toEqual({ reuseExistingRow: false })
  })

  it('miniapp + 非法形态 header → 不复用', () => {
    expect(
      resolveDeviceInitialIdentity({
        ...base,
        declaredClientType: ClientType.MINIAPP,
        headerDeviceId: 'not-a-device-id',
      }),
    ).toEqual({ reuseExistingRow: false })
  })

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const)(
    '浏览器（%s）+ header 但无 cookie → 忽略 header（cookie 是唯一下发通道）',
    (clientType) => {
      expect(resolveDeviceInitialIdentity({ ...base, declaredClientType: clientType })).toEqual({
        reuseExistingRow: false,
      })
    },
  )

  it('未声明 clientType → 按默认 admin-web，忽略 header（fail-closed）', () => {
    expect(
      resolveDeviceInitialIdentity({
        ...base,
        declaredClientType: undefined,
      }),
    ).toEqual({ reuseExistingRow: false })
  })

  it('浏览器 + 合法 cookie → 复用 cookie id 并保留既有 upsert 行为', () => {
    expect(
      resolveDeviceInitialIdentity({
        declaredClientType: ClientType.ADMIN_WEB,
        cookieDeviceId: COOKIE_DEVICE_ID,
        headerDeviceId: undefined,
        headerDeviceExists: false,
      }),
    ).toEqual({ reuseDeviceId: COOKIE_DEVICE_ID, reuseExistingRow: false })
  })

  it('miniapp 同时带 cookie 与 header → 优先签名 cookie（header 不能压过签名通道）', () => {
    expect(
      resolveDeviceInitialIdentity({
        declaredClientType: ClientType.MINIAPP,
        cookieDeviceId: COOKIE_DEVICE_ID,
        headerDeviceId: HEADER_DEVICE_ID,
        headerDeviceExists: true,
      }),
    ).toEqual({ reuseDeviceId: COOKIE_DEVICE_ID, reuseExistingRow: false })
  })

  it('cookie 非法形态（签名坏 / 旧形态）→ 不当作可复用设备', () => {
    expect(
      resolveDeviceInitialIdentity({
        declaredClientType: ClientType.ADMIN_WEB,
        cookieDeviceId: 'legacy-64-hex',
        headerDeviceId: undefined,
        headerDeviceExists: false,
      }),
    ).toEqual({ reuseExistingRow: false })
  })
})
