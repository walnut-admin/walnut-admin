import { Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MINIAPP_QR_CONFIRM_ENABLED, shouldShowQrEntry } from './entry'

describe('扫码入口显隐', () => {
  it('本地 feature flag 默认关闭（K7c 前不向普通 app 用户暴露）', () => {
    expect(MINIAPP_QR_CONFIRM_ENABLED).toBe(false)
  })

  it('当前会话 realm=admin 时显示（K7c 放开后自动生效）', () => {
    expect(shouldShowQrEntry({ realm: Realm.ADMIN })).toBe(true)
  })

  it('app realm / 未知 realm 默认不显示', () => {
    expect(shouldShowQrEntry({ realm: Realm.APP })).toBe(false)
    expect(shouldShowQrEntry({ realm: undefined })).toBe(false)
    expect(shouldShowQrEntry({})).toBe(false)
  })

  it('能力探测 / feature flag 任一允许时显示（K7c 前联调口）', () => {
    expect(shouldShowQrEntry({ realm: Realm.APP, featureEnabled: true })).toBe(true)
    expect(shouldShowQrEntry({ realm: Realm.APP, capabilityAllowed: true })).toBe(true)
  })
})
