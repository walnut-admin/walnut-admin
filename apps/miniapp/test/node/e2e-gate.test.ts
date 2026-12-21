import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyE2eGate, resolveE2eGate } from '../e2e-gate'

const REASON = '未找到微信开发者工具 CLI'
const HINT = '先 build:weapp，再确认 DevTools CLI 可用'

afterEach(() => {
  delete process.env.MINIAPP_E2E_REQUIRE
  vi.restoreAllMocks()
})

describe('test:weapp strict gate', () => {
  it('前置齐全：无论是否 strict 都 run', () => {
    expect(resolveE2eGate({ label: 'weapp', skipReason: null, requireMode: true })).toEqual({
      mode: 'run',
      message: null,
    })
    expect(resolveE2eGate({ label: 'weapp', skipReason: null, requireMode: false }).mode).toBe(
      'run',
    )
  })

  it('默认（未设 MINIAPP_E2E_REQUIRE）：缺环境仍跳过，但文案明确 SKIPPED ≠ PASS', () => {
    const decision = resolveE2eGate({ label: 'weapp', skipReason: REASON, requireMode: false })
    expect(decision.mode).toBe('skip')
    expect(decision.message).toContain('SKIPPED ≠ PASS')
    expect(decision.message).toContain(REASON)
  })

  it('strict（MINIAPP_E2E_REQUIRE=1）：缺 DevTools / dist 等任意前置 → fail，文案带原因与补齐提示', () => {
    const decision = resolveE2eGate({
      label: 'weapp',
      skipReason: REASON,
      strictHint: HINT,
      requireMode: true,
    })
    expect(decision.mode).toBe('fail')
    expect(decision.message).toContain('MINIAPP_E2E_REQUIRE=1')
    expect(decision.message).toContain(REASON)
    expect(decision.message).toContain(HINT)
  })

  it('不传 requireMode 时读取环境变量：1 → fail；unset → skip', () => {
    process.env.MINIAPP_E2E_REQUIRE = '1'
    expect(resolveE2eGate({ label: 'weapp', skipReason: REASON }).mode).toBe('fail')
    delete process.env.MINIAPP_E2E_REQUIRE
    expect(resolveE2eGate({ label: 'weapp', skipReason: REASON }).mode).toBe('skip')
  })

  it('applyE2eGate：strict + 缺环境直接抛错（不再落 describe.skip 的 exit 0）', () => {
    expect(() =>
      applyE2eGate({
        label: 'weapp',
        skipReason: REASON,
        strictHint: HINT,
        requireMode: true,
      }),
    ).toThrow(/MINIAPP_E2E_REQUIRE=1[\s\S]*拒绝 skip/)
  })

  it('applyE2eGate：默认宽松模式打印警告并返回 skip；run 不打印', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(applyE2eGate({ label: 'weapp', skipReason: REASON, requireMode: false })).toBe('skip')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(applyE2eGate({ label: 'weapp', skipReason: null, requireMode: true })).toBe('run')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
