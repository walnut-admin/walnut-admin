import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertServerE2eExpectedMode,
  assertServerE2eSuiteEnv,
  assertServerE2eSuiteFlag,
  readServerE2eExpectedMode,
  readServerE2eExpectedSuite,
  SERVER_E2E_ADMIN_NATIVE_OTP_ENV,
  SERVER_E2E_EXPECT_MODE_ENV,
  SERVER_E2E_EXPECT_SUITE_ENV,
} from './sentinels'

/**
 * 专用 run sentinel 的单测：脚本注入了期望模式 / 套件时，缺配套 env 必须 fail，
 * 而不是让整组 skipIf 静默绿。
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('assertServerE2eExpectedMode', () => {
  it('未注入 EXPECT_MODE（默认 observe 套件）→ 不干预既有 skip 语义', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_MODE_ENV, '')
    expect(readServerE2eExpectedMode()).toBeNull()
    expect(() =>
      assertServerE2eExpectedMode({ specMode: 'entry', actualMode: 'observe' }),
    ).not.toThrow()
  })

  it('期望 entry 且实际 entry → 通过', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_MODE_ENV, 'entry')
    expect(() =>
      assertServerE2eExpectedMode({ specMode: 'entry', actualMode: 'entry' }),
    ).not.toThrow()
  })

  it('期望 entry 但实际 observe → 抛错（不允许 entry spec 整组 skip 冒充绿）', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_MODE_ENV, 'entry')
    expect(() => assertServerE2eExpectedMode({ specMode: 'entry', actualMode: 'observe' })).toThrow(
      /专用 run 期望 AUTH_ADMISSION_MODE=entry[\s\S]*整组 skip/,
    )
  })

  it('本轮期望 all、本 spec 是 entry → 不抛错（该 spec 本来就不是这次 run 的对象）', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_MODE_ENV, 'all')
    expect(() =>
      assertServerE2eExpectedMode({ specMode: 'entry', actualMode: 'all' }),
    ).not.toThrow()
  })

  it('非法 EXPECT_MODE → 直接抛错，不静默降级', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_MODE_ENV, 'enforce-everything')
    expect(() => readServerE2eExpectedMode()).toThrow(/非法/)
  })
})

describe('assertServerE2eSuiteFlag', () => {
  it('套件 admin-native 缺 OTP 开关 → 抛错', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'admin-native')
    expect(() =>
      assertServerE2eSuiteFlag({
        suite: 'admin-native',
        flagName: 'SERVER_E2E_ADMIN_NATIVE_OTP',
        enabled: false,
        hint: 'test',
      }),
    ).toThrow(/缺少 SERVER_E2E_ADMIN_NATIVE_OTP=1[\s\S]*静默绿/)
  })

  it('套件 admin-native + OTP=1 → 返回 true', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'admin-native')
    expect(
      assertServerE2eSuiteFlag({
        suite: 'admin-native',
        flagName: 'SERVER_E2E_ADMIN_NATIVE_OTP',
        enabled: true,
        hint: 'test',
      }),
    ).toBe(true)
  })

  it('已注入其他套件 → 本套件不参与，返回 false 且不抛', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'app-password')
    expect(
      assertServerE2eSuiteFlag({
        suite: 'admin-native',
        flagName: 'SERVER_E2E_ADMIN_NATIVE_OTP',
        enabled: false,
        hint: 'test',
      }),
    ).toBe(false)
  })

  it('非法 EXPECT_SUITE → 直接抛错', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'admin-native-otp')
    expect(() => readServerE2eExpectedSuite()).toThrow(/非法/)
  })
})

describe('assertServerE2eSuiteEnv', () => {
  it('未注入套件 → 返回 null（默认 run 不受影响）', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, '')
    expect(assertServerE2eSuiteEnv()).toBeNull()
  })

  it('套件 admin-native 但缺 OTP 开关 → 在 globalSetup 阶段就抛错', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'admin-native')
    vi.stubEnv(SERVER_E2E_ADMIN_NATIVE_OTP_ENV, '')
    expect(() => assertServerE2eSuiteEnv()).toThrow(/缺少 SERVER_E2E_ADMIN_NATIVE_OTP=1/)
  })

  it('套件 admin-native 且 OTP=1 → 返回套件名', () => {
    vi.stubEnv(SERVER_E2E_EXPECT_SUITE_ENV, 'admin-native')
    vi.stubEnv(SERVER_E2E_ADMIN_NATIVE_OTP_ENV, '1')
    expect(assertServerE2eSuiteEnv()).toBe('admin-native')
  })
})
