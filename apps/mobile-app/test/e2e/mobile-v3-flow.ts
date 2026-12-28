/**
 * mobile-app 真 AVD E2E（v3 主链路；tracked runner，前置 / 环境变量 / 输出见同目录 README.md）。
 *
 * 真实链路：fresh APK -> headless AVD -> 真实后端（默认 127.0.0.1:3001）-> adb 真实触摸 +
 * WebView CDP：start-app -> 登录（OPAQUE+CAP -> TOTP）-> v3 会话密钥登记与签名 -> 资料页 ->
 * 重置设备签名密钥 -> recovery done -> 回首页 -> 资料页再载入（无 reset 循环）。
 * 缺凭据 / adb / 设备 / APK 直接 exit 2；步骤失败 exit 1；没有 skip 分支。
 * 脱敏：log / summary 不含凭据；原始抓包只落本地 `.local/`。AVD 是模拟器不是真机。
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { freshTotpCode } from './totp.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(HERE, '../..')
const REPO_ROOT = resolve(APP_ROOT, '../..')

const HELP_REQUESTED = process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')

const ANDROID_HOME = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? ''
const ADB =
  process.env.MOBILE_E2E_ADB ??
  (ANDROID_HOME
    ? join(ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
    : 'adb')
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = Number(process.env.MOBILE_E2E_CDP_PORT ?? 9222)
const APP_ID = process.env.MOBILE_E2E_APP_ID ?? 'com.walnut.mobile'
/** 以下两项是 `walnut-pixel` AVD profile 的屏幕参数（Pixel 7 风格：DPR 2.625 / 顶部偏移 128）；别的设备可用 env 覆盖。 */
const DPR = Number(process.env.MOBILE_E2E_DPR ?? 2.625)
const TOP = Number(process.env.MOBILE_E2E_TOP ?? 128)

const OUT = process.env.MOBILE_E2E_OUT ?? resolve(APP_ROOT, 'test-results/e2e/android-v3-flow')
const LOGS = join(OUT, 'logs')
const SHOTS = join(OUT, 'screenshots')
const LOCAL = join(OUT, '.local')
const CREDENTIALS =
  process.env.MOBILE_E2E_CREDENTIALS ?? resolve(REPO_ROOT, 'apps/e2e/.auth/credentials.json')
const TOTP_TRACKER =
  process.env.MOBILE_E2E_TOTP_TRACKER ?? resolve(REPO_ROOT, 'apps/e2e/.e2e/totp-step-tracker.json')

const USAGE = [
  'mobile-app 真 AVD E2E — v3 主链路（登录+MFA -> v3 会话密钥 -> 资料页 -> 重置本设备密钥 -> 回首页无循环）',
  '',
  '用法：',
  '  pnpm --filter @walnut/mobile-app test:e2e:android:flow',
  '  node apps/mobile-app/test/e2e/mobile-v3-flow.ts --help',
  '',
  '前置（缺一即 exit 2，不会 skip 成绿）：',
  '  - AVD 已启动（默认 serial=emulator-5554，`walnut-pixel` profile）',
  '  - APK 已安装：pnpm --filter @walnut/mobile-app android:version && pnpm --filter @walnut/mobile-app build:android && pnpm --filter @walnut/mobile-app android:assemble',
  '    -> adb install -r infra/native/android/app/build/outputs/apk/debug/app-debug.apk',
  '  - 应用指向可达后端：AVD 内用 http://10.0.2.2:3001/w/v1；后端真实栈（walnut_e2e）已就绪',
  '  - e2e 凭据 apps/e2e/.auth/credentials.json（userName / password / totpSecret；gitignored，不复制进仓）',
  '  - adb 在 PATH，或设置 ANDROID_HOME / ANDROID_SDK_ROOT',
  '',
  '环境变量：',
  '  ANDROID_HOME / ANDROID_SDK_ROOT   Android SDK（决定 adb 位置；缺省用 PATH 的 adb）',
  '  ANDROID_SERIAL                   设备 serial（默认 emulator-5554）',
  '  MOBILE_E2E_CREDENTIALS           凭据 JSON 路径（默认 apps/e2e/.auth/credentials.json）',
  '  MOBILE_E2E_OUT                   证据输出目录（默认 apps/mobile-app/test-results/e2e/android-v3-flow；gitignored）',
  '  MOBILE_E2E_CDP_PORT              WebView DevTools 端口（默认 9222）',
  '  MOBILE_E2E_TOTP_TRACKER          时间步账本（默认 apps/e2e/.e2e/totp-step-tracker.json，与 Web e2e 共享）',
  '  MOBILE_E2E_APP_ID                应用包名（默认 com.walnut.mobile）',
  '  MOBILE_E2E_DPR / MOBILE_E2E_TOP  设备屏幕参数（默认 2.625 / 128，对应 walnut-pixel）',
  '',
  '输出（全部落 MOBILE_E2E_OUT，目录已 gitignore）：',
  '  logs/mobile-v3.log、logs/mobile-v3-summary.json、screenshots/*.png、.local/mobile-v3-capture.raw.json',
  '',
  '退出码：0 = 全部步骤 passed；1 = 步骤失败（summary 写 failed + fatal）；2 = 前置缺失（凭据 / adb / 设备 / APK）。',
  '不进 GitHub-hosted CI（需要 Android SDK + AVD）；AVD 通过不是真机通过。',
].join('\n')

interface Credentials {
  userName?: unknown
  password?: unknown
  totpSecret?: unknown
}

interface CdpTarget {
  type?: string
  url?: string
  webSocketDebuggerUrl?: string
}

interface CdpMessage {
  id?: number
  method?: string
  error?: unknown
  result?: Record<string, unknown>
  params?: {
    requestId?: string
    request?: {
      url?: string
      method?: string
      headers?: Record<string, string>
      postData?: string
    }
    response?: { status?: number; mimeType?: string; headers?: Record<string, string> }
  }
}

interface CdpClient {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T>(expression: string) => Promise<T>
  onEvent: (fn: (message: CdpMessage) => void) => void
  close: () => void
}

interface ScreenState {
  hash: string
  testids: string[]
  mfa: boolean
  home: boolean
  profileLoaded: boolean
  profileLoading: boolean
  recovery: boolean
  recoveryDone: boolean
  error: string
  info: string
  body: string
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
  vw: number
  vh: number
}

type HeaderFlags = Record<string, string | boolean>

interface RequestEntry {
  at: string
  requestId: string
  method: string
  url: string
  headers: HeaderFlags
  body: Record<string, unknown> | null
  status: number | null
  envelopeCode?: number
  envelopeMsg?: string
  /** 响应签（`X-Response-Sign`）观测：v3 会话成功壳按端无关默认覆盖签发，记录实际 shape / version。 */
  responseSign?: { shape: string; version: string | null }
}

interface StepSummary {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  detail?: unknown
  error?: string
}

interface Summary {
  startedAt: string
  mode: string
  device: { serial: string; avd: string }
  steps: StepSummary[]
  screenshots: { name: string; bytes: number }[]
  v3?: unknown
  v3AfterProfile?: unknown
  finishedAt?: string
  passed?: boolean
  fatal?: string
  requests?: unknown
}

async function main(): Promise<void> {
  // ---------- 0) 前置检查（缺一即 exit 2，不 skip 成绿） ----------
  const failPrerequisite = (message: string): never => {
    console.error(`[mobile-e2e] 前置缺失：${message}`)
    process.exit(2)
  }

  if (!existsSync(CREDENTIALS)) {
    failPrerequisite(
      `凭据文件不存在：${CREDENTIALS}（跑完 e2e stack-setup 后会生成；或用 MOBILE_E2E_CREDENTIALS 指定）`,
    )
  }
  const version = spawnSync(ADB, ['version'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  })
  if (version.error || version.status !== 0) {
    failPrerequisite(`adb 不可用（ADB=${ADB}）；设置 ANDROID_HOME 或把 platform-tools 加进 PATH`)
  }
  const deviceState = spawnSync(ADB, ['-s', SERIAL, 'get-state'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  })
  if (deviceState.status !== 0 || String(deviceState.stdout).trim() !== 'device') {
    failPrerequisite(
      `设备 ${SERIAL} 不在线（adb -s ${SERIAL} get-state）；先启动 AVD 或设置 ANDROID_SERIAL`,
    )
  }
  const packages = spawnSync(ADB, ['-s', SERIAL, 'shell', 'pm', 'list', 'packages', APP_ID], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  })
  if (packages.status !== 0 || !String(packages.stdout).includes(`package:${APP_ID}`)) {
    failPrerequisite(`设备未安装 ${APP_ID}；先 build:android + android:assemble 并 adb install -r`)
  }

  mkdirSync(LOGS, { recursive: true })
  mkdirSync(SHOTS, { recursive: true })
  mkdirSync(LOCAL, { recursive: true })
  const LOG_PATH = join(LOGS, 'mobile-v3.log')
  writeFileSync(LOG_PATH, '')

  const auth = JSON.parse(readFileSync(CREDENTIALS, 'utf8')) as Credentials
  if (
    typeof auth.userName !== 'string' ||
    typeof auth.password !== 'string' ||
    typeof auth.totpSecret !== 'string' ||
    auth.userName === '' ||
    auth.password === '' ||
    auth.totpSecret === ''
  ) {
    failPrerequisite(`凭据文件缺字段（需要 userName / password / totpSecret）：${CREDENTIALS}`)
  }
  const ACCOUNT = auth.userName as string
  const PASSWORD = auth.password as string
  const TOTP_SECRET = auth.totpSecret as string
  const secrets = [PASSWORD, TOTP_SECRET, ACCOUNT]
  const redact = (input: unknown): string => {
    let text = String(input)
    for (const secret of secrets) if (secret !== '') text = text.split(secret).join('[SECRET]')
    return text.replace(/Bearer\s+\S+|eyJ[\w.-]+/g, '[TOKEN]')
  }
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
  const log = (event: string, payload: Record<string, unknown> = {}): void => {
    const safe = JSON.parse(
      JSON.stringify(payload, (_key: string, value: unknown) =>
        typeof value === 'string' ? redact(value) : value,
      ),
    ) as Record<string, unknown>
    appendFileSync(
      LOG_PATH,
      `${JSON.stringify({ ts: new Date().toISOString(), event, ...safe })}\n`,
    )
    console.log(`[mobile-e2e] ${event}`, JSON.stringify(safe))
  }

  const adb = (
    args: string[],
    options: { timeout?: number; allowFail?: boolean } = {},
  ): ReturnType<typeof spawnSync> => {
    const result = spawnSync(ADB, ['-s', SERIAL, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: options.timeout ?? 30_000,
    })
    if (result.status !== 0 && options.allowFail !== true) {
      const output = String(result.stderr || result.stdout || '').slice(0, 400)
      throw new Error(`adb ${args.join(' ')} failed: ${output}`)
    }
    return result
  }
  const adbShell = (
    command: string,
    options?: { timeout?: number; allowFail?: boolean },
  ): ReturnType<typeof spawnSync> => adb(['shell', command], options)

  const screenshotList: { name: string; bytes: number }[] = []
  const requests: RequestEntry[] = []
  const byId = new Map<string, RequestEntry>()
  const summary: Summary = {
    startedAt: new Date().toISOString(),
    mode: 'mobile-app real Capacitor APK on headless AVD + real backend',
    device: { serial: SERIAL, avd: 'walnut-pixel' },
    steps: [],
    screenshots: screenshotList,
  }

  let cdp: CdpClient | undefined
  const cdpClient = (): CdpClient => {
    if (cdp === undefined) throw new Error('CDP 尚未连接')
    return cdp
  }

  async function screen(name: string): Promise<string> {
    const remote = `/sdcard/mobile-e2e-${name}.png`
    adbShell(`screencap -p ${remote}`)
    const local = join(SHOTS, `${name}.png`)
    const pull = spawnSync(ADB, ['-s', SERIAL, 'pull', remote, local], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    })
    if (pull.status !== 0 || !existsSync(local)) {
      throw new Error(`screenshot pull failed: ${String(pull.stderr || pull.stdout)}`)
    }
    adbShell(`rm -f ${remote}`, { allowFail: true })
    const bytes = statSync(local).size
    screenshotList.push({ name, bytes })
    log('screenshot', { name, bytes })
    return local
  }

  async function connectCdp(): Promise<CdpClient> {
    const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as CdpTarget[]
    const page =
      targets.find((target) => target.type === 'page' && /localhost/.test(target.url ?? '')) ??
      targets.find((target) => target.type === 'page') ??
      targets[0]
    if (page?.webSocketDebuggerUrl === undefined) {
      throw new Error(`no WebView page target on CDP port ${CDP_PORT}`)
    }
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', () => resolveOpen(), { once: true })
      ws.addEventListener('error', () => rejectOpen(new Error('CDP ws error')), { once: true })
    })
    let seq = 0
    const pending = new Map<
      number,
      { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
    >()
    const listeners: ((message: CdpMessage) => void)[] = []
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage
      if (message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id)
        pending.delete(message.id)
        if (entry === undefined) return
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
        else entry.resolve(message.result ?? {})
      } else if (message.method !== undefined) {
        for (const listener of listeners) listener(message)
      }
    })
    const send = (
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<Record<string, unknown>> =>
      new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
        const id = ++seq
        pending.set(id, { resolve: resolveSend, reject: rejectSend })
        ws.send(JSON.stringify({ id, method, params }))
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id)
            rejectSend(new Error(`CDP timeout: ${method}`))
          }
        }, 30_000)
      })
    const evaluate = async <T>(expression: string): Promise<T> => {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      })
      if (result.exceptionDetails) {
        throw new Error(
          `evaluate exception: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}`,
        )
      }
      return (result.result as { value?: T } | undefined)?.value as T
    }
    return { send, evaluate, onEvent: (fn) => listeners.push(fn), close: () => ws.close() }
  }

  const state = (): Promise<ScreenState> =>
    cdpClient().evaluate<ScreenState>(`(() => {
      const q = (s) => document.querySelector(s)
      const txt = (s) => q(s)?.innerText?.trim() ?? ''
      return {
        hash: location.hash,
        testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
        mfa: !!q('[data-testid=mfa-step]'),
        home: !!q('[data-testid=home-screen]'),
        profileLoaded: !!q('[data-testid=profile-nickname]'),
        profileLoading: !!q('[data-testid=profile-loading]'),
        recovery: !!q('[data-testid=sign-recovery-page]'),
        recoveryDone: !!q('[data-testid=sign-recovery-done]'),
        error: txt('[data-testid=login-error]') || txt('[data-testid=profile-error]') || txt('[data-testid=sign-recovery-error]'),
        info: txt('[data-testid=login-info]') || txt('[data-testid=profile-info]') || txt('[data-testid=sign-recovery-done]'),
        body: document.body.innerText.slice(0, 800),
      }
    })()`)

  async function waitFor(
    predicate: (value: ScreenState) => boolean,
    timeoutMs: number,
    label: string,
  ): Promise<ScreenState> {
    const start = Date.now()
    let last: ScreenState | undefined
    while (Date.now() - start < timeoutMs) {
      last = await state()
      if (predicate(last)) return last
      await sleep(500)
    }
    throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last).slice(0, 700)}`)
  }

  async function tap(selector: string, label: string): Promise<void> {
    const rect = await cdpClient().evaluate<Rect | null>(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)})
      if (!e) return null
      e.scrollIntoView({ block: 'center', inline: 'nearest' })
      const r = e.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }
    })()`)
    if (rect === null) throw new Error(`tap target missing: ${selector}`)
    await sleep(350)
    const fresh = await cdpClient().evaluate<Rect>(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)})
      const r = e.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }
    })()`)
    const x = Math.round((fresh.x + fresh.w / 2) * DPR)
    const y = Math.round(TOP + (fresh.y + fresh.h / 2) * DPR)
    log('tap', {
      label,
      selector,
      x,
      y,
      css: {
        x: Math.round(fresh.x),
        y: Math.round(fresh.y),
        w: Math.round(fresh.w),
        h: Math.round(fresh.h),
      },
    })
    adbShell(`input tap ${x} ${y}`)
    await sleep(700)
  }

  async function typeInto(selector: string, value: string, label: string): Promise<void> {
    await tap(selector, label)
    await sleep(500)
    const focused = await cdpClient().evaluate<boolean>(
      `document.activeElement === document.querySelector(${JSON.stringify(selector)})`,
    )
    log('focus', { label, focused })
    await cdpClient().send('Input.insertText', { text: value })
    await sleep(500)
    const length = await cdpClient().evaluate<number>(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
    )
    log('typed', { label, chars: value.length, fieldLength: length })
    if (length !== value.length)
      throw new Error(`type mismatch for ${label}: fieldLength=${length}`)
  }

  async function runStep<T>(name: string, run: () => Promise<T>): Promise<T> {
    const startedAt = Date.now()
    try {
      const detail = await run()
      summary.steps.push({ name, status: 'passed', durationMs: Date.now() - startedAt, detail })
      log('step_passed', { step: name, durationMs: Date.now() - startedAt, detail })
      return detail
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error)).slice(0, 900)
      summary.steps.push({
        name,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        error: message,
      })
      log('step_failed', { step: name, error: message })
      try {
        await screen(`FAILED-${name.replace(/[^a-z0-9-]/gi, '_')}`)
      } catch {
        // 失败截图本身失败不覆盖原始错误
      }
      throw error
    }
  }

  const SIGN = [
    '/security/sign/challenge',
    '/security/sign/initial',
    '/security/sign/aes-key',
    '/security/sign/reset',
  ]
  const countOf = (list: RequestEntry[], url: string): number =>
    list.filter((entry) => entry.url === url && entry.method === 'POST').length

  let appPid = ''
  const totpCode = async (purpose: string): Promise<string> => {
    const code = await freshTotpCode(TOTP_SECRET, { stateFile: TOTP_TRACKER })
    if (!/^\d{6}$/.test(code)) throw new Error('TOTP generation failed')
    log('totpGenerated', { purpose, length: code.length })
    return code
  }

  try {
    // ---------- 1) fresh app start ----------
    await runStep('start-app', async () => {
      adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
      adbShell(`pm clear ${APP_ID}`)
      adbShell('logcat -c', { allowFail: true })
      adbShell(`am start -W -n ${APP_ID}/.MainActivity`)
      appPid = String(adbShell(`pidof ${APP_ID}`).stdout).trim()
      if (appPid === '') throw new Error('app process not started')
      adb(['forward', '--remove', `tcp:${CDP_PORT}`], { allowFail: true })
      adb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
      log('appStarted', { pid: appPid, cdpPort: CDP_PORT })
      // wait for WebView CDP target
      let connected = false
      for (let index = 0; index < 40 && !connected; index += 1) {
        try {
          const targets = (await (
            await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
          ).json()) as CdpTarget[]
          connected = Array.isArray(targets) && targets.some((target) => target.type === 'page')
        } catch {
          // CDP 端口还没起来：继续轮询
        }
        if (!connected) await sleep(500)
      }
      if (!connected) throw new Error('WebView CDP target did not appear')
      return { pid: appPid }
    })

    cdp = await connectCdp()
    await cdp.send('Network.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    cdp.onEvent((message) => {
      if (message.method === 'Network.requestWillBeSent') {
        const request = message.params?.request ?? {}
        const rawUrl = typeof request.url === 'string' ? request.url : ''
        if (!rawUrl.includes('/w/v1/')) return
        const url = rawUrl
          .replace(/^https?:\/\/[^/]+/, '')
          .replace(/\?.*$/, '')
          .slice('/w/v1'.length)
        const headers: HeaderFlags = {}
        for (const [key, value] of Object.entries(request.headers ?? {})) {
          const lower = key.toLowerCase()
          if (lower === 'x-sign') {
            const signValue = String(value)
            headers.xSignShape = /^v2\.[a-z0-9]+\.[0-9a-f]{64}$/.test(signValue)
              ? 'v2'
              : /^v3\.pk1-/.test(signValue)
                ? 'v3-pre'
                : /^v3\.sk1-/.test(signValue)
                  ? 'v3'
                  : signValue.length > 0
                    ? 'other'
                    : 'empty'
            if (headers.xSignShape === 'v3' || headers.xSignShape === 'v3-pre') {
              headers.signKid = `${signValue.split('.')[1]?.slice(0, 14) ?? ''}…`
            }
          }
          if (lower === 'x-sign-version') headers.signVersion = String(value)
          if (lower === 'x-response-sign-version') headers.responseSignAccept = String(value)
          if (lower === 'x-client-type') headers.clientType = String(value)
          if (lower === 'x-nonce') headers.hasNonce = String(value).length > 0
          if (lower === 'x-sign-ticket') headers.hasTicket = String(value).length > 0
          if (lower === 'authorization') headers.hasAuthorization = true
          if (lower === 'x-device-id') headers.hasDeviceId = true
        }
        let body: Record<string, unknown> | null = null
        if (typeof request.postData === 'string' && request.postData !== '') {
          try {
            const parsed = JSON.parse(request.postData) as Record<string, unknown>
            body = {
              keys: parsed !== null && typeof parsed === 'object' ? Object.keys(parsed) : [],
              length: request.postData.length,
            }
            if (typeof parsed.rsaPubKey === 'string') {
              body.rsaPubKeyPresent = parsed.rsaPubKey.startsWith('-----BEGIN PUBLIC KEY-----')
            }
            if (typeof parsed.force === 'boolean') body.force = parsed.force
            if (parsed.preAuthKey !== undefined) body.preAuthKeyPresent = parsed.preAuthKey !== null
            if (typeof parsed.kid === 'string') body.kidPrefix = `${parsed.kid.slice(0, 14)}…`
          } catch {
            body = { length: request.postData.length }
          }
        }
        const entry: RequestEntry = {
          at: new Date().toISOString(),
          requestId: message.params?.requestId ?? '',
          method: request.method ?? 'GET',
          url,
          headers,
          body,
          status: null,
        }
        requests.push(entry)
        if (message.params?.requestId !== undefined) byId.set(message.params.requestId, entry)
      } else if (message.method === 'Network.responseReceived') {
        const requestId = message.params?.requestId
        const entry = requestId === undefined ? undefined : byId.get(requestId)
        const status = message.params?.response?.status
        if (entry !== undefined && typeof status === 'number') {
          entry.status = status
          const responseHeaders = message.params?.response?.headers
          if (responseHeaders !== undefined && responseHeaders !== null) {
            let shape: string | null = null
            let responseVersion: string | null = null
            for (const [key, value] of Object.entries(responseHeaders)) {
              const lower = key.toLowerCase()
              if (lower === 'x-response-sign') {
                const signValue = String(value)
                shape = /^v3\.[0-9a-z-]+\.[0-9a-f]{64}$/i.test(signValue)
                  ? 'v3'
                  : /^v2\./.test(signValue)
                    ? 'v2'
                    : signValue.length > 0
                      ? 'other'
                      : 'empty'
              }
              if (lower === 'x-response-sign-version') responseVersion = String(value)
            }
            if (shape !== null) entry.responseSign = { shape, version: responseVersion }
          }
          const contentType = String(message.params?.response?.mimeType ?? '')
          if (
            requestId !== undefined &&
            (entry.url.includes('/w/v1') || contentType.includes('json'))
          ) {
            cdpClient()
              .send('Network.getResponseBody', { requestId })
              .then((result) => {
                try {
                  const json = JSON.parse(String(result.body)) as { code?: unknown; msg?: unknown }
                  if (typeof json.code === 'number') entry.envelopeCode = json.code
                  if (typeof json.msg === 'string')
                    entry.envelopeMsg = redact(json.msg).slice(0, 120)
                } catch {
                  // 非 JSON 响应（静态资源等）忽略
                }
              })
              .catch(() => {
                // 响应体已被丢弃（重定向 / 缓存）时忽略
              })
          }
        }
      }
    })
    await sleep(800)
    log('cdpAttached', { pid: appPid })

    // ---------- 2) login screen -> password tab -> OPAQUE+CAP -> TOTP -> home ----------
    await runStep('login-password-and-totp', async () => {
      const initial = await waitFor(
        (value) => value.testids.includes('login-screen') || value.testids.includes('home-screen'),
        25_000,
        'login screen',
      )
      log('initialState', {
        hash: initial.hash,
        testids: initial.testids,
        body: initial.body.slice(0, 300),
      })
      if (initial.testids.includes('login-screen')) {
        await screen('01-login-page')
        await waitFor(
          (value) => value.testids.includes('login-password-tab'),
          10_000,
          'password tab',
        )
        await tap('[data-testid=login-password-tab]', 'login-password-tab')
        await waitFor(
          (value) => value.testids.includes('password-identifier'),
          8_000,
          'password form',
        )
      }
      if ((await state()).testids.includes('password-identifier')) {
        await typeInto('[data-testid=password-identifier]', ACCOUNT, 'identifier')
        await typeInto('[data-testid=password-input]', PASSWORD, 'password')
        const filled = await cdpClient().evaluate<{ id: number; pw: number; disabled?: boolean }>(
          `({ id: document.querySelector('[data-testid=password-identifier]').value.length, pw: document.querySelector('[data-testid=password-input]').value.length, disabled: document.querySelector('[data-testid=password-login-submit]')?.disabled })`,
        )
        log('filled', filled)
        await tap('[data-testid=password-login-submit]', 'password-login-submit')
        log('passwordSubmitted', { at: new Date().toISOString() })
        let current = await waitFor(
          (value) => value.mfa || value.home || value.error !== '',
          90_000,
          'mfa or home after password login',
        )
        if (current.error !== '')
          throw new Error(`password login error: ${redact(current.error).slice(0, 200)}`)
        if (current.mfa) {
          await screen('02-mfa-step')
          const status = await waitFor(
            (value) => value.testids.includes('mfa-code') || value.error !== '',
            20_000,
            'mfa status ready',
          )
          if (status.error !== '')
            throw new Error(`mfa status error: ${redact(status.error).slice(0, 200)}`)
          const code = await totpCode('mobile-login-mfa')
          await tap('[data-testid=mfa-step] input', 'mfa-code-input')
          const focused = await cdpClient().evaluate<boolean>(
            `document.activeElement === document.querySelector('[data-testid=mfa-step] input')`,
          )
          log('focusMfa', { focused })
          await cdpClient().send('Input.insertText', { text: code })
          await sleep(400)
          const length = await cdpClient().evaluate<number>(
            `document.querySelector('[data-testid=mfa-step] input').value.length`,
          )
          log('typedMfa', { chars: length })
          if (length !== 6) throw new Error(`mfa input length ${length}`)
          await tap('[data-testid=mfa-step] button.primary', 'mfa-submit')
          current = await waitFor(
            (value) => value.home || value.error !== '',
            30_000,
            'home after MFA',
          )
          if (current.error !== '')
            throw new Error(`mfa error: ${redact(current.error).slice(0, 200)}`)
        }
        if (!current.home)
          throw new Error(`not on home after login; testids=${current.testids.join(',')}`)
      }
      await sleep(2000)
      await screen('03-home-after-login')
      return { routeHash: (await state()).hash, home: true, mfa: true }
    })

    await runStep('login-handshake-and-signed-requests', async () => {
      // v3：MFA 成功后客户端应登记 session key（SignFree 的 /auth/session-key/*），随后已登录请求用 v3.sk1-*
      const startedAt = Date.now()
      let registrations: RequestEntry[] = []
      let v3Signed: RequestEntry[] = []
      while (Date.now() - startedAt < 25_000) {
        registrations = requests.filter(
          (entry) => entry.url === '/auth/session-key/register' && entry.method !== 'OPTIONS',
        )
        v3Signed = requests.filter((entry) => entry.headers.xSignShape === 'v3')
        // 登录后 home 页可能暂无已签名业务请求（v3 首次出现通常在进入资料页 / 下一次业务请求）。
        // 这里等登记完成即可；v3 签名的硬断言放在 `profile-and-reset-entry`（资料页 GET）。
        if (registrations.length >= 1) break
        await sleep(300)
      }
      const all = requests
      const handshake = {
        challenge: countOf(all, SIGN[0]!),
        initial: countOf(all, SIGN[1]!),
        aesKey: countOf(all, SIGN[2]!),
      }
      log('loginHandshake', handshake)
      if (handshake.challenge < 1 || handshake.initial < 1 || handshake.aesKey < 1) {
        throw new Error(`login handshake incomplete: ${JSON.stringify(handshake)}`)
      }
      const signed = all.filter(
        (entry) => entry.headers.xSignShape !== undefined && entry.headers.xSignShape !== 'empty',
      )
      const shapes = [...new Set(signed.map((entry) => entry.headers.xSignShape))]
      // v3-only：native 登录阶段全 SignFree（首个签名请求是登录后业务请求），本步允许 signedCount=0；
      // 但一旦出现签名请求必须是 v3.sk1-*；「必须出现 v3 请求」的硬断言在资料页 GET。
      if (shapes.some((shape) => shape !== 'v3')) {
        throw new Error(`v3-only: unexpected sign shapes during login: ${JSON.stringify(shapes)}`)
      }
      const preAuthKeyPresent = all.some((entry) => entry.body?.preAuthKeyPresent === true)
      const v3Pre = all.filter((entry) => entry.headers.xSignShape === 'v3-pre')
      const v3 = {
        sessionKeyRegister: registrations.length,
        registerUrls: registrations.map((entry) => `${entry.method} ${entry.url}`),
        registerBody: registrations[0]?.body ?? null,
        registerEnvelopeCodes: registrations.map((entry) => entry.envelopeCode ?? null),
        signShapes: shapes,
        signVersions: [
          ...new Set(signed.map((entry) => entry.headers.signVersion).filter(Boolean)),
        ],
        v3SignedRequests: v3Signed.length,
        v3Sample: v3Signed.slice(0, 6).map((entry) => `${entry.method} ${entry.url}`),
        firstV3SignKid: v3Signed[0]?.headers.signKid ?? null,
        nativeSignFree: {
          preAuthKeyPresent,
          v3preRequests: v3Pre.length,
          loginEndpoints: all
            .filter((entry) => /opaque\/.*login\/(start|finish)/.test(entry.url))
            .map((entry) => `${entry.url}:${String(entry.headers.xSignShape ?? 'none')}`),
        },
      }
      summary.v3 = v3
      log('v3Facts', v3)
      if (preAuthKeyPresent || v3Pre.length > 0) {
        throw new Error(
          `v3: native mobile must stay sign-free — saw preAuthKey/v3-pre: ${JSON.stringify({ preAuthKeyPresent, v3pre: v3Pre.length })}`,
        )
      }
      if (registrations.length < 1) {
        throw new Error(
          `v3: missing /auth/session-key/register after MFA; shapes=${JSON.stringify(shapes)} urls=${all.map((entry) => `${entry.method} ${entry.url}`).join(' | ')}`,
        )
      }
      const registerBody = registrations[0]?.body ?? {}
      const keys = registerBody.keys
      if (
        !Array.isArray(keys) ||
        !keys.includes('kid') ||
        !keys.includes('publicKey') ||
        !keys.includes('signature')
      ) {
        throw new Error(
          `v3: register body missing kid/publicKey/signature: ${JSON.stringify(registerBody)}`,
        )
      }
      if (v3Signed.length > 0 && !v3Signed.every((entry) => entry.headers.signVersion === '3')) {
        throw new Error('v3: v3.sk1-* request missing X-Sign-Version: 3')
      }
      return { handshake, signedCount: signed.length, signShapes: shapes, v3 }
    })

    // ---------- 3) home -> profile -> device signing key card -> reset entry ----------
    await runStep('profile-and-reset-entry', async () => {
      let current = await state()
      if (!current.testids.includes('profile-screen')) {
        await tap('[data-testid=profile-entry]', 'profile-entry')
        current = await waitFor(
          (value) => value.profileLoaded || value.error !== '',
          20_000,
          'profile loaded',
        )
      }
      if (!current.profileLoaded) {
        throw new Error(`profile did not load: ${redact(current.error).slice(0, 200)}`)
      }
      // v3 硬断言：资料页 GET 必须由 sk1- 的 v3 签名（X-Sign-Version 3 + X-Sign v3.sk1-*）
      await sleep(1200)
      const all = requests
      const profileGets = all.filter(
        (entry) => entry.url === '/system/user/me/profile' && entry.method === 'GET',
      )
      const lastProfile = profileGets[profileGets.length - 1]
      const v3Now = all.filter((entry) => entry.headers.xSignShape === 'v3')
      summary.v3AfterProfile = {
        profileGetCount: profileGets.length,
        lastProfileShape: lastProfile?.headers.xSignShape ?? 'none',
        lastProfileVersion: lastProfile?.headers.signVersion ?? null,
        lastProfileKid: lastProfile?.headers.signKid ?? null,
        lastProfileCode: lastProfile?.envelopeCode ?? null,
        profileResponseSign: lastProfile?.responseSign ?? null,
        v3SignedRequests: v3Now.length,
        v3Sample: v3Now.slice(0, 6).map((entry) => `${entry.method} ${entry.url}`),
        allShapes: [
          ...new Set(
            all
              .filter(
                (entry) =>
                  entry.headers.xSignShape !== undefined && entry.headers.xSignShape !== 'empty',
              )
              .map((entry) => entry.headers.xSignShape),
          ),
        ],
      }
      log('v3AfterProfile', summary.v3AfterProfile as Record<string, unknown>)
      if (
        lastProfile === undefined ||
        lastProfile.headers.xSignShape !== 'v3' ||
        lastProfile.headers.signVersion !== '3'
      ) {
        throw new Error(
          `v3: profile GET not signed with v3.sk1-: ${JSON.stringify(summary.v3AfterProfile)}`,
        )
      }
      if (lastProfile.envelopeCode !== 20000) {
        throw new Error(`v3: profile GET not 20000: ${JSON.stringify(summary.v3AfterProfile)}`)
      }
      if (lastProfile.responseSign?.shape !== 'v3') {
        throw new Error(
          `response-sign: profile GET not signed with v3: ${JSON.stringify(summary.v3AfterProfile)}`,
        )
      }
      await sleep(800)
      await screen('04-profile-loaded')
      const card = await cdpClient().evaluate<string | null>(
        `(() => { const e = document.querySelector('[data-testid=sign-key-card]'); return e ? e.innerText.slice(0, 200) : null })()`,
      )
      log('signKeyCard', { text: redact(card ?? '').slice(0, 160) })
      if (card === null || !card.includes('设备签名密钥')) {
        throw new Error('sign-key card not found on profile')
      }
      await tap('[data-testid=sign-key-recovery-entry]', 'sign-key-recovery-entry')
      current = await waitFor(
        (value) => value.recovery || value.recoveryDone || value.error !== '',
        15_000,
        'sign recovery page',
      )
      if (!current.recovery) {
        throw new Error(
          `recovery page not shown: ${JSON.stringify({ testids: current.testids, error: redact(current.error).slice(0, 200) })}`,
        )
      }
      await sleep(500)
      await screen('05-sign-recovery-attempt')
      return { cardPresent: true, recovery: true, hash: current.hash }
    })

    // ---------- 4) 安全检查并重置 -> done -> first registration ----------
    await runStep('reset-sign-key-and-done', async () => {
      const index = requests.length
      await tap('[data-testid=sign-recovery-attempt]', 'sign-recovery-attempt')
      const current = await waitFor(
        (value) => value.recoveryDone || value.error !== '',
        40_000,
        'sign recovery done',
      )
      if (!current.recoveryDone) {
        throw new Error(`reset did not succeed: ${redact(current.error).slice(0, 240)}`)
      }
      await sleep(800)
      await screen('06-sign-recovery-done')
      // give the follow-up requests a moment to be captured
      await sleep(1200)
      const list = requests.slice(index)
      const resets = list.filter(
        (entry) => entry.url === '/security/sign/reset' && entry.method === 'POST',
      )
      const lastResetAt = list.findLastIndex((entry) => entry.url === '/security/sign/reset')
      const after = list.slice(lastResetAt + 1)
      const detail = {
        done: true,
        info: redact(current.info).slice(0, 160),
        resetRequests: resets.map((entry) => ({
          body: entry.body,
          envelopeCode: entry.envelopeCode ?? null,
          httpStatus: entry.status,
        })),
        afterResetSequence: after.map(
          (entry) =>
            `${entry.method} ${entry.url}${entry.envelopeCode ? ` code=${entry.envelopeCode}` : ''}`,
        ),
        handshakeAfterReset: {
          challenge: countOf(after, '/security/sign/challenge'),
          initial: countOf(after, '/security/sign/initial'),
          aesKey: countOf(after, '/security/sign/aes-key'),
        },
      }
      log('resetFacts', detail)
      if (resets.length !== 1) throw new Error(`expected 1 reset call, got ${resets.length}`)
      if (
        detail.handshakeAfterReset.challenge < 1 ||
        detail.handshakeAfterReset.initial < 1 ||
        detail.handshakeAfterReset.aesKey < 1
      ) {
        throw new Error(
          `first registration after reset incomplete: ${JSON.stringify(detail.handshakeAfterReset)}`,
        )
      }
      return detail
    })

    // ---------- 5) back home -> profile again: new key works, no reset loop ----------
    await runStep('post-reset-profile-and-no-loop', async () => {
      await tap('[data-testid=sign-recovery-home]', 'sign-recovery-home')
      const home = await waitFor(
        (value) => value.home || value.error !== '',
        15_000,
        'home after recovery',
      )
      if (!home.home) throw new Error('did not return to home')
      await sleep(1200)
      await screen('07-home-after-recovery')
      const index = requests.length
      await tap('[data-testid=profile-entry]', 'profile-entry')
      const profile = await waitFor(
        (value) => value.profileLoaded || value.error !== '',
        20_000,
        'profile after recovery',
      )
      if (!profile.profileLoaded) {
        throw new Error(`profile after reset did not load: ${redact(profile.error).slice(0, 200)}`)
      }
      await sleep(1200)
      await screen('08-profile-after-recovery')
      const list = requests.slice(index)
      const detail = {
        profileLoaded: true,
        profileGets: list
          .filter((entry) => entry.url === '/system/user/me/profile' && entry.method === 'GET')
          .map((entry) => ({
            envelopeCode: entry.envelopeCode ?? null,
            signed: !!entry.headers.xSignShape,
          })),
        resetCount: list.filter((entry) => entry.url === '/security/sign/reset').length,
        handshakes: {
          challenge: countOf(list, '/security/sign/challenge'),
          initial: countOf(list, '/security/sign/initial'),
          aesKey: countOf(list, '/security/sign/aes-key'),
        },
        v3AfterReset: {
          signShapes: [
            ...new Set(
              list
                .filter(
                  (entry) =>
                    entry.headers.xSignShape !== undefined && entry.headers.xSignShape !== 'empty',
                )
                .map((entry) => entry.headers.xSignShape),
            ),
          ],
          signVersions: [
            ...new Set(list.map((entry) => entry.headers.signVersion).filter(Boolean)),
          ],
          sessionKeyRegister: countOf(list, '/auth/session-key/register'),
          profileSignedShapes: list
            .filter((entry) => entry.url === '/system/user/me/profile' && entry.method === 'GET')
            .map((entry) => entry.headers.xSignShape ?? 'none'),
        },
      }
      log('postResetFacts', detail)
      if (detail.resetCount !== 0) throw new Error('unexpected reset loop after recovery')
      return detail
    })

    summary.finishedAt = new Date().toISOString()
    summary.passed =
      summary.steps.length > 0 && summary.steps.every((step) => step.status === 'passed')
    summary.requests = {
      total: requests.length,
      signed: requests.filter(
        (entry) => entry.headers.xSignShape !== undefined && entry.headers.xSignShape !== 'empty',
      ).length,
      signShapes: [
        ...new Set(
          requests
            .filter((entry) => entry.headers.xSignShape)
            .map((entry) => entry.headers.xSignShape),
        ),
      ],
      reset: requests
        .filter((entry) => entry.url === '/security/sign/reset')
        .map((entry) => ({ body: entry.body, envelopeCode: entry.envelopeCode ?? null })),
      responseSigns: requests
        .filter((entry) => entry.responseSign !== undefined)
        .map((entry) => ({
          method: entry.method,
          url: entry.url,
          shape: entry.responseSign?.shape ?? null,
          version: entry.responseSign?.version ?? null,
          status: entry.status,
          envelopeCode: entry.envelopeCode ?? null,
        })),
      responseSignAcceptHeaderSeen: requests.some(
        (entry) => entry.headers.responseSignAccept === '3',
      ),
      envelopeCodes: requests
        .filter((entry) => typeof entry.envelopeCode === 'number')
        .map((entry) => entry.envelopeCode),
    }
    log('finished', {
      passed: summary.passed,
      steps: summary.steps.map((step) => `${step.name}:${step.status}`),
    })
    writeFileSync(
      join(LOGS, 'mobile-v3-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    )
    writeFileSync(
      join(LOCAL, 'mobile-v3-capture.raw.json'),
      JSON.stringify(requests, null, 1),
      'utf8',
    )
    process.exitCode = summary.passed === true ? 0 : 1
  } catch (error) {
    summary.finishedAt = new Date().toISOString()
    summary.passed = false
    summary.fatal = redact(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    ).slice(0, 2000)
    log('fatal', { error: summary.fatal.slice(0, 900) })
    writeFileSync(
      join(LOGS, 'mobile-v3-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    )
    writeFileSync(
      join(LOCAL, 'mobile-v3-capture.raw.json'),
      JSON.stringify(requests, null, 1),
      'utf8',
    )
    process.exitCode = 1
  } finally {
    try {
      cdp?.close()
    } catch {
      // close 失败不影响退出码
    }
    try {
      adb(['forward', '--remove', `tcp:${CDP_PORT}`], { allowFail: true })
    } catch {
      // 清理失败不影响退出码
    }
  }
}

if (HELP_REQUESTED) {
  console.log(USAGE)
} else {
  void main().catch((error: unknown) => {
    console.error(`[mobile-e2e] 未捕获错误：${String(error)}`)
    process.exitCode = 1
  })
}
