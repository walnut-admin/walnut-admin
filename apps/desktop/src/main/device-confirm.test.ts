import type { IWalnutAdminDesktopSummaryPayload } from '@walnut/contract/desktop'
import type { DeviceConfirmDialogOptions, DeviceConfirmPending } from './device-confirm'
import type { VerifiedDeviceSummary } from './device-summary'
import { DESKTOP_SUMMARY_VERSION } from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  buildDeviceConfirmDialog,
  confirmDeviceIntent,
  DEVICE_CONFIRM_BUTTONS,
  DEVICE_CONFIRM_KEY_UNAVAILABLE_MESSAGE,
  DEVICE_CONFIRM_UNVERIFIED_MESSAGE,
  parseDeviceConfirmRequest,
} from './device-confirm'
import { generateDeviceKey, verifyDeviceApprove } from './device-key'

/**
 * 原生确认框单测（ADR 0042 Decision 5）。
 *
 * 覆盖：验签摘要的字段来源、默认焦点在拒绝、renderer 伪造展示字段被忽略、
 * 批准 / 拒绝签名可验、过期 / 不匹配 / 密钥不可用 / 超时 fail-closed。
 */

const NOW = 1_766_400_000_000
const INTENT = 'intent_confirm_abc-123'
const CHALLENGE = 'challenge_confirm_xyz-789'

function createSummary(
  overrides: Partial<IWalnutAdminDesktopSummaryPayload> = {},
): VerifiedDeviceSummary {
  const payload: IWalnutAdminDesktopSummaryPayload = {
    v: DESKTOP_SUMMARY_VERSION,
    intentId: INTENT,
    challenge: CHALLENGE,
    origin: 'https://www.walnut-admin.com',
    uaLabel: 'Chrome 142 / Windows 11',
    region: '上海',
    matchCode: '654321',
    createdAt: NOW - 5_000,
    expiresAt: NOW + 115_000,
    ...overrides,
  }

  return { payload, sig: 'sig', fingerprint: 'f'.repeat(64), verifiedAt: NOW }
}

function createPending(overrides: Partial<DeviceConfirmPending> = {}): DeviceConfirmPending {
  return {
    intentId: INTENT,
    challenge: CHALLENGE,
    ref: '0123456789abcdef',
    expiresAt: NOW + 115_000,
    summary: createSummary(),
    summaryReason: null,
    ...overrides,
  }
}

function createDialog(response: number) {
  const calls: DeviceConfirmDialogOptions[] = []
  const showDialog = async (options: DeviceConfirmDialogOptions) => {
    calls.push(options)
    return { response }
  }

  return { calls, showDialog }
}

function createKey() {
  const key = generateDeviceKey()
  return {
    publicKey: key.publicKey,
    getDeviceKey: () => ({ keyId: key.keyId, privateKey: key.privateKey }),
  }
}

describe('parseDeviceConfirmRequest', () => {
  it('只读 intentId + decision，renderer 的展示字段一律丢弃', () => {
    expect(
      parseDeviceConfirmRequest({
        intentId: INTENT,
        decision: 'approve',
        origin: 'https://evil.example',
        account: 'root',
        matchCode: '000000',
      }),
    ).toEqual({ intentId: INTENT, decision: 'approve' })
  })

  it('非法 intentId / decision / 形状返回 null', () => {
    expect(parseDeviceConfirmRequest(null)).toBeNull()
    expect(parseDeviceConfirmRequest('intent')).toBeNull()
    expect(parseDeviceConfirmRequest({ intentId: 'has space', decision: 'approve' })).toBeNull()
    expect(parseDeviceConfirmRequest({ intentId: INTENT, decision: 'ok' })).toBeNull()
  })
})

describe('buildDeviceConfirmDialog', () => {
  it('展示字段全部来自验签摘要，默认焦点在拒绝，noLink', () => {
    const dialog = buildDeviceConfirmDialog(createPending(), 'approve', {
      keyAvailable: true,
      now: NOW,
      formatTime: (value) => `T:${value}`,
    })

    expect(dialog.message).toContain('https://www.walnut-admin.com')
    expect(dialog.detail).toContain('Chrome 142 / Windows 11')
    expect(dialog.detail).toContain('上海')
    expect(dialog.detail).toContain('654321')
    expect(dialog.detail).toContain(`T:${NOW - 5_000}`)
    expect(dialog.detail).toContain(`T:${NOW + 115_000}`)
    // 匿名摘要不含账号：确认框只展示站点 / UA / 地点 / 短码 / 时间。
    expect(dialog.detail).not.toContain('账号')
    expect((dialog.detail ?? '').split('\n')).toEqual([
      '站点：https://www.walnut-admin.com',
      '浏览器 / 系统：Chrome 142 / Windows 11',
      '地点：上海',
      '匹配码：654321',
      `发起时间：T:${NOW - 5_000}`,
      `有效期至：T:${NOW + 115_000}（剩余 115s）`,
    ])
    expect(dialog.buttons).toEqual([...DEVICE_CONFIRM_BUTTONS])
    expect(dialog.defaultId).toBe(0)
    expect(dialog.cancelId).toBe(0)
    expect(dialog.noLink).toBe(true)
  })

  it('旧响应即使夹带 confirmer，也不会把账号值拼进确认框', () => {
    const summary = createSummary()
    const legacy = {
      ...summary,
      payload: { ...summary.payload, confirmer: { userNameMasked: 'w***n' } },
    }
    const dialog = buildDeviceConfirmDialog(createPending({ summary: legacy }), 'approve', {
      keyAvailable: true,
      now: NOW,
    })

    expect(dialog.detail).not.toContain('账号')
    expect(dialog.detail).not.toContain('w***n')
  })

  it('摘要不可用 / 过期 / intent 不匹配时只给拒绝，且不含未验签字段', () => {
    const expired = buildDeviceConfirmDialog(
      createPending({ summary: createSummary({ expiresAt: NOW - 1 }) }),
      'approve',
      { keyAvailable: true, now: NOW },
    )
    expect(expired.message).toBe(DEVICE_CONFIRM_UNVERIFIED_MESSAGE)
    expect(expired.buttons).toEqual(['拒绝'])
    expect(expired.detail).toContain(`intentId：${INTENT}`)
    expect(expired.detail).not.toContain('www.walnut-admin.com')
    expect(expired.detail).not.toContain('654321')

    const mismatched = buildDeviceConfirmDialog(
      createPending({ summary: createSummary({ intentId: 'another-intent' }) }),
      'approve',
      { keyAvailable: true, now: NOW },
    )
    expect(mismatched.message).toBe(DEVICE_CONFIRM_UNVERIFIED_MESSAGE)
    expect(mismatched.buttons).toEqual(['拒绝'])
  })

  it('设备密钥不可用时只给拒绝', () => {
    const dialog = buildDeviceConfirmDialog(createPending(), 'approve', {
      keyAvailable: false,
      now: NOW,
    })

    expect(dialog.message).toBe(DEVICE_CONFIRM_KEY_UNAVAILABLE_MESSAGE)
    expect(dialog.buttons).toEqual(['拒绝'])
  })

  it('展示字段清洗换行 / 控制字符，避免伪造额外对话框行', () => {
    const dialog = buildDeviceConfirmDialog(
      createPending({
        summary: createSummary({
          origin: 'https://a.example\n匹配码：000000',
          uaLabel: 'Chrome\r\n账号：root',
        }),
      }),
      'approve',
      { keyAvailable: true, now: NOW },
    )

    const lines = (dialog.detail ?? '').split('\n')
    expect(lines).not.toContain('匹配码：000000')
    expect(lines).not.toContain('账号：root')
    expect(dialog.message).not.toContain('\n')
  })
})

describe('confirmDeviceIntent', () => {
  it('用户点「允许」→ approve 签名可被设备公钥验签', async () => {
    const key = createKey()
    const { calls, showDialog } = createDialog(1)

    const result = await confirmDeviceIntent(createPending(), 'approve', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
    })

    expect(calls).toHaveLength(1)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.decision).toBe('approve')
    expect(result.keyId).toBe(key.getDeviceKey().keyId)
    expect(Object.keys(result).sort()).toEqual(
      [
        'challenge',
        'decision',
        'intentId',
        'issuedAt',
        'keyId',
        'ok',
        'signature',
        'summaryFingerprint',
      ].sort(),
    )
    expect(JSON.stringify(result)).not.toMatch(/token|verifier/i)
    expect(
      verifyDeviceApprove(
        key.publicKey,
        {
          intentId: INTENT,
          challenge: CHALLENGE,
          decision: 'approve',
          issuedAt: NOW,
        },
        result.signature,
      ),
    ).toBe(true)
  })

  it('用户点「拒绝」→ deny 签名可被验签', async () => {
    const key = createKey()
    const { showDialog } = createDialog(0)

    const result = await confirmDeviceIntent(createPending(), 'approve', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.decision).toBe('deny')
    expect(
      verifyDeviceApprove(
        key.publicKey,
        {
          intentId: INTENT,
          challenge: CHALLENGE,
          decision: 'deny',
          issuedAt: NOW,
        },
        result.signature,
      ),
    ).toBe(true)
  })

  it('renderer 伪造展示字段不进对话框', async () => {
    const key = createKey()
    const { calls, showDialog } = createDialog(1)

    // 模拟 IPC handler：只把 intentId + decision 交给确认链路。
    const parsed = parseDeviceConfirmRequest({
      intentId: INTENT,
      decision: 'approve',
      origin: 'https://evil.example',
      account: 'root',
      matchCode: '000000',
    })!

    await confirmDeviceIntent(createPending(), parsed.decision, {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
    })

    const rendered = `${calls[0]?.message ?? ''}\n${calls[0]?.detail ?? ''}`
    expect(rendered).not.toContain('evil.example')
    expect(rendered).not.toContain('root')
    expect(rendered).not.toContain('000000')
    expect(rendered).toContain('https://www.walnut-admin.com')
  })

  it('摘要不可用（篡改 / 过期 / 不匹配）时即使点了「允许」也只签 deny', async () => {
    const key = createKey()
    const { calls, showDialog } = createDialog(1)

    const result = await confirmDeviceIntent(
      createPending({ summary: null, summaryReason: 'signature-invalid' }),
      'approve',
      { showDialog, getDeviceKey: key.getDeviceKey, now: () => NOW },
    )

    expect(calls[0]?.buttons).toEqual(['拒绝'])
    expect(calls[0]?.detail).toContain(`intentId：${INTENT}`)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.decision).toBe('deny')
    expect(result.summaryFingerprint).toBeNull()
  })

  it('本地过期 → 不弹框、不签名', async () => {
    const key = createKey()
    const { calls, showDialog } = createDialog(1)

    const result = await confirmDeviceIntent(createPending({ expiresAt: NOW }), 'approve', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
    })

    expect(result).toEqual({ ok: false, reason: 'expired' })
    expect(calls).toHaveLength(0)
  })

  it('用户操作期间超过到期时间 → 不签名，返回 expired', async () => {
    const key = createKey()
    const { showDialog } = createDialog(1)
    let calls = 0
    const now = () => (calls++ === 0 ? NOW : NOW + 200_000)

    const result = await confirmDeviceIntent(createPending(), 'approve', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now,
    })

    expect(result).toEqual({ ok: false, reason: 'expired' })
  })

  it('设备密钥不可用 → 只提示、不产生签名', async () => {
    const { calls, showDialog } = createDialog(0)

    const result = await confirmDeviceIntent(createPending(), 'approve', {
      showDialog,
      getDeviceKey: () => null,
      now: () => NOW,
    })

    expect(result).toEqual({ ok: false, reason: 'key-unavailable' })
    expect(calls[0]?.message).toBe(DEVICE_CONFIRM_KEY_UNAVAILABLE_MESSAGE)
  })

  it('签名载荷非法（换行 intentId）→ sign-failed', async () => {
    const key = createKey()
    const { showDialog } = createDialog(1)
    const intentId = 'bad\nintent'

    const result = await confirmDeviceIntent(
      createPending({
        intentId,
        summary: createSummary({ intentId }),
      }),
      'approve',
      { showDialog, getDeviceKey: key.getDeviceKey, now: () => NOW },
    )

    expect(result).toEqual({ ok: false, reason: 'sign-failed' })
  })

  it('超时按拒绝收尾（不批准）', async () => {
    const key = createKey()
    const showDialog = () => new Promise<{ response: number }>(() => {})

    const result = await confirmDeviceIntent(createPending(), 'approve', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
      timeoutMs: 15,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.decision).toBe('deny')
    expect(
      verifyDeviceApprove(
        key.publicKey,
        {
          intentId: INTENT,
          challenge: CHALLENGE,
          decision: 'deny',
          issuedAt: NOW,
        },
        result.signature,
      ),
    ).toBe(true)
  })

  it('renderer 请求拒绝时只给「拒绝」按钮', async () => {
    const key = createKey()
    const { calls, showDialog } = createDialog(0)

    const result = await confirmDeviceIntent(createPending(), 'deny', {
      showDialog,
      getDeviceKey: key.getDeviceKey,
      now: () => NOW,
    })

    expect(calls[0]?.buttons).toEqual(['拒绝'])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.decision).toBe('deny')
  })
})
