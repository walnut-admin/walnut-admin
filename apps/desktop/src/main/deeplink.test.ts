import type { DesktopDeepLink } from '../shared/desktop-api'
import type { ProtocolClientApp } from './deeplink'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import {
  DEEP_LINK_MAX_CHALLENGE_LENGTH,
  DEEP_LINK_MAX_INTENT_LENGTH,
  DEEP_LINK_MAX_TICKET_LENGTH,
  DEEP_LINK_MAX_URL_LENGTH,
  DEEP_LINK_PROTOCOL,
  DeepLinkReceiver,
  findDeepLink,
  handleDeepLink,
  parseDeepLink,
  registerProtocolClient,
} from './deeplink'

/**
 * H1 深链地基的纯逻辑测试。
 *
 * 覆盖：三条白名单路径、未知 host/path、参数长度与格式、fragment 提取、冷启动排队、
 * renderer ready 后按序投递、投递失败重试、队列满丢最旧、QR 深链重复入队去重，
 * 以及**日志不含 ticket**、QR IPC 事件只带白名单字段（ticket + ref，不含原始 URL）。
 * 不测真实 Electron：`DeepLinkReceiver` 用替身 sink，解析器不依赖 Electron 运行时。
 */

const INTENT = 'intent_abc-123_DEF'
const CHALLENGE = 'challenge_xyz-789'
const TICKET = 'ticket_CANARY_do_not_leak_1234567890'

const DEVICE_URL = `${DEEP_LINK_PROTOCOL}://auth/device?intent=${INTENT}&challenge=${CHALLENGE}`
const QR_URL = `${DEEP_LINK_PROTOCOL}://auth/qr#t=${TICKET}`
const CONFIRM_URL = `${DEEP_LINK_PROTOCOL}://qr/confirm#t=${TICKET}`

function createReceiver(maxPending = 20): {
  receiver: DeepLinkReceiver
  logs: string[]
  delivered: DesktopDeepLink[]
} {
  const logs: string[] = []
  const delivered: DesktopDeepLink[] = []
  const receiver = new DeepLinkReceiver((line) => logs.push(line), maxPending)
  receiver.setSink((event) => {
    delivered.push(event)
    return true
  })
  return { receiver, logs, delivered }
}

function deviceLink(intent: string, challenge = CHALLENGE): string {
  return `${DEEP_LINK_PROTOCOL}://auth/device?intent=${intent}&challenge=${challenge}`
}

describe('parseDeepLink 合法路径', () => {
  it('auth/device：从 query 取 intent / challenge，ref 是 16 位 hex 摘要', () => {
    const result = parseDeepLink(DEVICE_URL)
    expect(result).toEqual({
      ok: true,
      link: { route: 'auth/device', intent: INTENT, challenge: CHALLENGE },
      ref: expect.stringMatching(/^[0-9a-f]{16}$/),
    })
  })

  it('auth/qr：ticket 只从 fragment 提取', () => {
    const result = parseDeepLink(QR_URL)
    expect(result).toEqual({
      ok: true,
      link: { route: 'auth/qr', ticket: TICKET },
      ref: expect.stringMatching(/^[0-9a-f]{16}$/),
    })
  })

  it('qr/confirm：从 fragment 提取 ticket', () => {
    const result = parseDeepLink(CONFIRM_URL)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.link).toEqual({ route: 'qr/confirm', ticket: TICKET })
  })

  it('host 大小写不敏感（DNS 语义），path 保持精确', () => {
    expect(
      parseDeepLink(`${DEEP_LINK_PROTOCOL}://AUTH/device?intent=${INTENT}&challenge=${CHALLENGE}`)
        .ok,
    ).toBe(true)
    expect(
      parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/Device?intent=${INTENT}&challenge=${CHALLENGE}`),
    ).toMatchObject({ ok: false, reason: 'unknown-path' })
  })

  it('边界长度可通过（intent/challenge 128、ticket 256）', () => {
    expect(parseDeepLink(deviceLink('a'.repeat(DEEP_LINK_MAX_INTENT_LENGTH))).ok).toBe(true)
    expect(
      parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr#t=${'b'.repeat(DEEP_LINK_MAX_TICKET_LENGTH)}`)
        .ok,
    ).toBe(true)
  })
})

describe('parseDeepLink 白名单与 URL 形状', () => {
  it('未知 host 拒绝', () => {
    expect(
      parseDeepLink(`${DEEP_LINK_PROTOCOL}://evil/device?intent=${INTENT}&challenge=${CHALLENGE}`),
    ).toEqual({
      ok: false,
      reason: 'unknown-host',
      route: 'unknown',
    })
  })

  it('未知 path 拒绝（含尾斜杠 / 大小写变体）', () => {
    for (const path of ['/unknown', '/device/', '/Device', '/device/x']) {
      expect(
        parseDeepLink(
          `${DEEP_LINK_PROTOCOL}://auth${path}?intent=${INTENT}&challenge=${CHALLENGE}`,
        ),
      ).toMatchObject({ ok: false, reason: 'unknown-path' })
    }
  })

  it('非白名单协议拒绝', () => {
    expect(
      parseDeepLink(`https://auth/device?intent=${INTENT}&challenge=${CHALLENGE}`),
    ).toMatchObject({ ok: false, reason: 'unsupported-protocol' })
  })

  it('非法 URL / 空串拒绝', () => {
    expect(parseDeepLink('not a url')).toMatchObject({ ok: false, reason: 'invalid-url' })
    expect(parseDeepLink('')).toMatchObject({ ok: false, reason: 'invalid-url' })
  })

  it('超长整条 URL 在解析前拒绝', () => {
    const tooLong = `${DEEP_LINK_PROTOCOL}://auth/device?intent=${'a'.repeat(DEEP_LINK_MAX_URL_LENGTH)}&challenge=${CHALLENGE}`
    expect(parseDeepLink(tooLong)).toMatchObject({ ok: false, reason: 'url-too-long' })
  })

  it('带 userinfo / 端口等异常形状拒绝', () => {
    expect(
      parseDeepLink(
        `${DEEP_LINK_PROTOCOL}://user:pw@auth/device?intent=${INTENT}&challenge=${CHALLENGE}`,
      ),
    ).toMatchObject({ ok: false, reason: 'invalid-url-shape' })
    expect(
      parseDeepLink(
        `${DEEP_LINK_PROTOCOL}://auth:1234/device?intent=${INTENT}&challenge=${CHALLENGE}`,
      ),
    ).toMatchObject({ ok: false, reason: 'invalid-url-shape' })
  })
})

describe('parseDeepLink 参数校验', () => {
  it('auth/device 只接受 intent / challenge；verifier 等额外参数拒绝', () => {
    for (const extra of ['verifier=secret', 'ticket=abc', 'intentId=x']) {
      expect(parseDeepLink(`${DEVICE_URL}&${extra}`)).toMatchObject({
        ok: false,
        reason: 'unexpected-query',
      })
    }
  })

  it('auth/device 不允许 fragment', () => {
    expect(parseDeepLink(`${DEVICE_URL}#t=${TICKET}`)).toMatchObject({
      ok: false,
      reason: 'unexpected-fragment',
    })
  })

  it('缺少参数 / 重复参数分别拒绝', () => {
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/device?intent=${INTENT}`)).toMatchObject({
      ok: false,
      reason: 'missing-parameter',
    })
    expect(parseDeepLink(`${DEVICE_URL}&intent=${INTENT}`)).toMatchObject({
      ok: false,
      reason: 'duplicate-parameter',
    })
  })

  it('参数超长拒绝（129 / 超长 ticket）', () => {
    expect(parseDeepLink(deviceLink('a'.repeat(DEEP_LINK_MAX_INTENT_LENGTH + 1)))).toMatchObject({
      ok: false,
      reason: 'parameter-too-long',
    })
    expect(
      parseDeepLink(deviceLink(INTENT, 'b'.repeat(DEEP_LINK_MAX_CHALLENGE_LENGTH + 1))),
    ).toMatchObject({ ok: false, reason: 'parameter-too-long' })
    expect(
      parseDeepLink(
        `${DEEP_LINK_PROTOCOL}://auth/qr#t=${'c'.repeat(DEEP_LINK_MAX_TICKET_LENGTH + 1)}`,
      ),
    ).toMatchObject({ ok: false, reason: 'parameter-too-long' })
  })

  it('非法字符（空格 / percent-encoded 控制字符 / base64 变体）拒绝', () => {
    for (const bad of ['bad%20value', 'bad%0Avalue', 'a+b', 'a=b', 'a/b', '中文']) {
      expect(parseDeepLink(deviceLink(bad))).toMatchObject({
        ok: false,
        reason: 'invalid-parameter',
      })
    }
  })

  it('auth/qr 不接受 query 里的 ticket', () => {
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr?t=${TICKET}`)).toMatchObject({
      ok: false,
      reason: 'unexpected-query',
    })
  })

  it('auth/qr 的 fragment 只接受 t；缺失 / 重复 / 额外键 / 空值分别拒绝', () => {
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr`)).toMatchObject({
      ok: false,
      reason: 'missing-parameter',
    })
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr#t=a&t=b`)).toMatchObject({
      ok: false,
      reason: 'duplicate-parameter',
    })
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr#t=${TICKET}&verifier=x`)).toMatchObject({
      ok: false,
      reason: 'unexpected-fragment',
    })
    expect(parseDeepLink(`${DEEP_LINK_PROTOCOL}://auth/qr#t=`)).toMatchObject({
      ok: false,
      reason: 'invalid-parameter',
    })
  })
})

describe('findDeepLink / registerProtocolClient（保留既有协议行为）', () => {
  it('从 argv 找第一个协议参数（scheme 大小写不敏感），忽略其它参数', () => {
    expect(findDeepLink(['electron.exe', '/app', DEVICE_URL, QR_URL])).toBe(DEVICE_URL)
    expect(findDeepLink(['electron.exe', `WALNUT-ADMIN://auth/qr#t=${TICKET}`])).toBe(
      `WALNUT-ADMIN://auth/qr#t=${TICKET}`,
    )
    expect(findDeepLink(['electron.exe', '--flag'])).toBeNull()
  })

  it('打包态只注册协议；开发态带上 electron 可执行文件与 app 目录', () => {
    const packaged = vi.fn(() => true)
    const packagedApp: ProtocolClientApp = {
      isPackaged: true,
      getAppPath: () => '/tmp/app',
      setAsDefaultProtocolClient: packaged,
    }
    registerProtocolClient(packagedApp)
    expect(packaged).toHaveBeenCalledWith(DEEP_LINK_PROTOCOL)

    const dev = vi.fn(() => true)
    const devApp: ProtocolClientApp = {
      isPackaged: false,
      getAppPath: () => '/tmp/app',
      setAsDefaultProtocolClient: dev,
    }
    registerProtocolClient(devApp)
    expect(dev).toHaveBeenCalledWith(DEEP_LINK_PROTOCOL, process.execPath, ['/tmp/app'])
  })
})

describe('深链接收器：冷启动排队与 ready 握手', () => {
  it('renderer 未 ready 时排队，markRendererReady 后按入队顺序投递', () => {
    const { receiver, logs, delivered } = createReceiver()
    receiver.receive(deviceLink('intent-1'))
    receiver.receive(QR_URL)
    expect(delivered).toEqual([])
    expect(logs.some((line) => line.includes('queued path=auth/device'))).toBe(true)
    expect(logs.some((line) => line.includes('pending=2'))).toBe(true)

    receiver.markRendererReady()
    expect(delivered.map((link) => link.route)).toEqual(['auth/device', 'auth/qr'])
    expect(logs.some((line) => line.includes('delivered path=auth/device'))).toBe(true)
    expect(logs.some((line) => line.includes('delivered path=auth/qr'))).toBe(true)
  })

  it('ready 之后新事件立即投递', () => {
    const { receiver, delivered } = createReceiver()
    receiver.markRendererReady()
    receiver.receive(DEVICE_URL)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({
      route: 'auth/device',
      intent: INTENT,
      challenge: CHALLENGE,
    })
  })

  it('renderer 重新加载（markRendererNotReady）后重新排队，恢复后不重复投递旧事件', () => {
    const { receiver, delivered } = createReceiver()
    receiver.markRendererReady()
    receiver.receive(deviceLink('intent-1'))
    receiver.markRendererNotReady()
    receiver.receive(deviceLink('intent-2'))
    expect(
      delivered.map((link) => (link.route === 'auth/device' ? link.intent : link.route)),
    ).toEqual(['intent-1'])

    receiver.markRendererReady()
    expect(
      delivered.map((link) => (link.route === 'auth/device' ? link.intent : link.route)),
    ).toEqual(['intent-1', 'intent-2'])
  })

  it('投递失败保留队列，下一次 ready / 安装 sink 后重试且不丢事件', () => {
    const logs: string[] = []
    const failed = vi.fn(() => false)
    const receiver = new DeepLinkReceiver((line) => logs.push(line))
    receiver.setSink(failed)
    receiver.markRendererReady()

    receiver.receive(deviceLink('intent-1'))
    expect(logs.some((line) => line.includes('delivery-failed'))).toBe(true)

    receiver.receive(deviceLink('intent-2'))
    expect(failed).toHaveBeenCalledTimes(2)

    const delivered: DesktopDeepLink[] = []
    receiver.setSink((event) => {
      delivered.push(event)
      return true
    })
    expect(
      delivered.map((link) => (link.route === 'auth/device' ? link.intent : link.route)),
    ).toEqual(['intent-1', 'intent-2'])
  })

  it('队列满丢最旧一条并记日志（不静默）', () => {
    const { receiver, logs, delivered } = createReceiver(2)
    receiver.receive(deviceLink('intent-1'))
    receiver.receive(deviceLink('intent-2'))
    receiver.receive(deviceLink('intent-3'))
    expect(logs.some((line) => line.includes('dropped reason=queue-full'))).toBe(true)

    receiver.markRendererReady()
    expect(
      delivered.map((link) => (link.route === 'auth/device' ? link.intent : link.route)),
    ).toEqual(['intent-2', 'intent-3'])
  })

  it('handleDeepLink 保留聚焦行为，并把解析结果交给接收器', () => {
    const focus = vi.fn()
    const { receiver, delivered } = createReceiver()
    handleDeepLink(DEVICE_URL, focus, receiver)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(delivered).toEqual([])

    receiver.markRendererReady()
    expect(delivered).toHaveLength(1)
  })

  it('auth/device 解析成功后进入确认链路钩子；QR 深链不触发', () => {
    const onDeviceIntent = vi.fn()

    handleDeepLink(DEVICE_URL, () => {}, createReceiver().receiver, { onDeviceIntent })
    expect(onDeviceIntent).toHaveBeenCalledTimes(1)
    expect(onDeviceIntent).toHaveBeenCalledWith({
      intent: INTENT,
      challenge: CHALLENGE,
      ref: expect.stringMatching(/^[0-9a-f]{16}$/),
    })

    handleDeepLink(QR_URL, () => {}, createReceiver().receiver, { onDeviceIntent })
    expect(onDeviceIntent).toHaveBeenCalledTimes(1)

    handleDeepLink(
      `${DEEP_LINK_PROTOCOL}://auth/device?intent=bad%20intent&challenge=${CHALLENGE}`,
      () => {},
      createReceiver().receiver,
      { onDeviceIntent },
    )
    expect(onDeviceIntent).toHaveBeenCalledTimes(1)
  })
})

describe('日志与 IPC 载荷脱敏', () => {
  it('accepted / queued / delivered 日志只含 path + ref，不含 ticket；IPC 只带白名单字段', () => {
    const { receiver, logs, delivered } = createReceiver()
    receiver.receive(QR_URL)
    receiver.markRendererReady()

    const joined = logs.join('\n')
    expect(joined).toContain('path=auth/qr')
    expect(joined).toMatch(/ref=[0-9a-f]{16}/)
    expect(joined).not.toContain(TICKET)
    expect(joined).not.toContain('walnut-admin://')

    expect(delivered).toEqual([
      {
        route: 'auth/qr',
        ticket: TICKET,
        ref: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    ])
    const serialized = JSON.parse(JSON.stringify(delivered)) as Array<Record<string, unknown>>
    expect(Object.keys(serialized[0] ?? {}).sort()).toEqual(['ref', 'route', 'ticket'])
    expect(JSON.stringify(delivered)).not.toContain('walnut-admin://')
  })

  it('auth/device 日志不出现 intent / challenge 原文', () => {
    const { receiver, logs } = createReceiver()
    receiver.receive(DEVICE_URL)
    const joined = logs.join('\n')
    expect(joined).not.toContain(INTENT)
    expect(joined).not.toContain(CHALLENGE)
    expect(joined).toContain('path=auth/device')
  })

  it('拒绝日志只给 reason + 白名单 path，不回显原始 URL / 参数值', () => {
    const { receiver, logs } = createReceiver()
    receiver.receive(`${DEVICE_URL}&verifier=VERIFIER_CANARY_123`)
    receiver.receive(`${DEEP_LINK_PROTOCOL}://evil/device?intent=SECRET_INTENT_CANARY`)

    const joined = logs.join('\n')
    expect(joined).toContain('rejected reason=unexpected-query path=auth/device')
    expect(joined).toContain('rejected reason=unknown-host path=unknown')
    expect(joined).not.toContain('VERIFIER_CANARY_123')
    expect(joined).not.toContain('SECRET_INTENT_CANARY')
  })

  it('qr/confirm 的 IPC 事件同样只带 route + ticket + ref', () => {
    const { receiver, logs, delivered } = createReceiver()
    receiver.markRendererReady()
    receiver.receive(CONFIRM_URL)
    expect(delivered).toEqual([
      { route: 'qr/confirm', ticket: TICKET, ref: expect.stringMatching(/^[0-9a-f]{16}$/) },
    ])
    expect(logs.join('\n')).not.toContain(TICKET)
  })

  it('相同 QR 深链重复入队只保留一条，重复日志同样不含 ticket', () => {
    const { receiver, logs, delivered } = createReceiver()
    receiver.receive(QR_URL)
    receiver.receive(QR_URL)
    receiver.receive(CONFIRM_URL)

    expect(logs.some((line) => line.includes('duplicate path=auth/qr'))).toBe(true)
    expect(logs.join('\n')).not.toContain(TICKET)

    receiver.markRendererReady()
    expect(delivered.map((link) => link.route)).toEqual(['auth/qr', 'qr/confirm'])
  })

  it('renderer ready 后相同 QR 深链只投递一次；reload 后允许重新投递给新页面', () => {
    const { receiver, logs, delivered } = createReceiver()
    receiver.markRendererReady()

    receiver.receive(QR_URL)
    receiver.receive(QR_URL)
    expect(delivered).toHaveLength(1)
    expect(logs.some((line) => line.includes('duplicate path=auth/qr'))).toBe(true)
    expect(logs.join('\n')).not.toContain(TICKET)

    receiver.markRendererNotReady()
    receiver.receive(QR_URL)
    receiver.markRendererReady()
    expect(delivered).toHaveLength(2)
  })

  it('queue-full 丢最旧时日志不含被丢弃票的 ticket', () => {
    const { receiver, logs, delivered } = createReceiver(1)
    receiver.receive(QR_URL)
    receiver.receive(CONFIRM_URL)

    expect(logs.some((line) => line.includes('dropped reason=queue-full'))).toBe(true)
    expect(logs.join('\n')).not.toContain(TICKET)

    receiver.markRendererReady()
    expect(delivered).toEqual([
      { route: 'qr/confirm', ticket: TICKET, ref: expect.stringMatching(/^[0-9a-f]{16}$/) },
    ])
  })
})
