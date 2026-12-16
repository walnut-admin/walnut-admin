import { describe, expect, it } from 'vitest'
import { isUserCenterRouteName, resolveUserCenterRouteName } from '../user-center-route'

describe('header user center route resolver', () => {
  it('prefers Me when the current realm exposes it', () => {
    expect(resolveUserCenterRouteName((name) => name === 'Me' || name === 'AppSelfService')).toBe(
      'Me',
    )
  })

  it('falls back to AppSelfService when Me is absent (app realm)', () => {
    expect(resolveUserCenterRouteName((name) => name === 'AppSelfService')).toBe('AppSelfService')
  })

  it('returns null when neither route is accessible', () => {
    expect(resolveUserCenterRouteName(() => false)).toBeNull()
  })

  it('recognizes user center route names for avatar visibility', () => {
    expect(isUserCenterRouteName('Me')).toBe(true)
    expect(isUserCenterRouteName('AppSelfService')).toBe(true)
    expect(isUserCenterRouteName('QrConfirm')).toBe(false)
    expect(isUserCenterRouteName(undefined)).toBe(false)
  })
})
