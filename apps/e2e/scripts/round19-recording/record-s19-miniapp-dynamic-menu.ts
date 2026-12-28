/**
 * Round19 · S19 跨端真实联动录制：小程序动态菜单权限传播。
 * 左 Web（Playwright Chromium 1440×900, recordVideo）root A：角色管理编辑 app-user → 取消/恢复
 * 勾选「关于」（component=miniapp/about）并保存 PUT 20000。
 * 右 Miniapp（微信开发者工具模拟器，非真微信；automator 逐帧截图约 1fps → 15fps）：B 首页
 * 动态入口出现 → 打开关于页 → A 移除菜单 → B 切「我的」回首页重拉权限 → 入口消失 →
 * 直接 reLaunch /pages/about/index 被守卫拦回首页 → A 恢复 → 入口恢复。
 * 前置：development 后端 :3001（Miniapp UA 豁免）、静态代理 4173、Miniapp dist 已构建、setup-s19-fixtures 已授予；凭据/token 不写日志。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S19）
 */
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { newBrowserContext, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { withPg } from '../../lib/pg.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { rolePermissionsKey, withRedis } from '../../lib/redis.ts'
import { captureEnvelopes, loginViaUI, navigateInApp, waitForEnvelope } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s19-miniapp-dynamic-menu')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MINIAPP_RAW_DIR = path.join(OUT, 'miniapp-raw')
const MINI_SHOTS_DIR = path.join(MINIAPP_RAW_DIR, 'shots')
const MINI_FIXED_DIR = path.join(MINIAPP_RAW_DIR, 'fixed')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')
const MINIAPP_PROJECT = path.join(REPO, 'apps/miniapp')
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const APP_USER_ROLE = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'
const DEVTOOLS_CLI = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
].find((candidate): candidate is string => typeof candidate === 'string' && candidate !== '')
const MINI_VIDEO_FPS = 15
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

for (const dir of [OUT, WEB_RAW_DIR, MINIAPP_RAW_DIR, MINI_SHOTS_DIR, SHOTS_DIR, LOG_DIR]) {
  mkdirSync(dir, { recursive: true })
}
for (const dir of [WEB_RAW_DIR, MINI_SHOTS_DIR, SHOTS_DIR]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}
rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
for (const name of ['capture.json', 'miniapp-screen.mp4']) {
  rmSync(path.join(MINIAPP_RAW_DIR, name), { force: true })
}

interface Account {
  userName: string
  password: string
  userId: string
}
const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as { s19b: Account }
const b = accounts.s19b

interface TimelineEvent {
  at: string
  t: number
  event: string
  detail?: Record<string, unknown>
}
const timeline: TimelineEvent[] = []
const scriptStart = Date.now()
function mark(event: string, detail?: Record<string, unknown>): void {
  const t = Date.now()
  timeline.push({ at: new Date(t).toISOString(), t, event, ...(detail ? { detail } : {}) })
  writeFileSync(
    path.join(OUT, 'events.json'),
    `${JSON.stringify({ scriptStart, timeline }, null, 2)}\n`,
  )
  console.log(
    `[${((t - scriptStart) / 1000).toFixed(1).padStart(6)}s] ${event}${detail ? ` ${JSON.stringify(detail)}` : ''}`,
  )
}

interface MiniPage {
  data: () => Promise<Record<string, unknown>>
}
interface MiniProgram {
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  currentPage: () => Promise<MiniPage>
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  reLaunch: (url: string) => Promise<unknown>
  switchTab: (url: string) => Promise<unknown>
  screenshot: (options: { path: string }) => Promise<unknown>
  close: () => Promise<void>
}
interface AutomatorCtor {
  new (): {
    launch: (options: {
      cliPath: string
      projectPath: string
      timeout: number
    }) => Promise<MiniProgram>
  }
}
declare const getCurrentPages: () => Array<Record<string, unknown>>
interface MiniShot {
  at: number
  file: string
  bytes: number
}
const MINI_VIDEO_FIXED = MINI_VIDEO_FPS

let miniProgram: MiniProgram | null = null
const miniShots: MiniShot[] = []
let miniCaptureLoop: Promise<void> | null = null
const miniCapture = { stopping: false }
let miniCaptureQueue: Promise<void> = Promise.resolve()
function withMini<T>(task: () => Promise<T>): Promise<T> {
  const run = miniCaptureQueue.then(task, task)
  miniCaptureQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

const DEVTOOLS_FOCUS_PY = [
  'import ctypes, ctypes.wintypes as w, time, json',
  'user32 = ctypes.windll.user32',
  'target = [0]',
  '@ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)',
  'def cb(hwnd, lp):',
  '    if user32.IsWindowVisible(hwnd):',
  '        n = user32.GetWindowTextLengthW(hwnd)',
  '        if n > 0:',
  '            b = ctypes.create_unicode_buffer(n + 1)',
  '            user32.GetWindowTextW(hwnd, b, n + 1)',
  "            if 'walnut-miniapp' in b.value:",
  '                target[0] = hwnd',
  '    return True',
  'user32.EnumWindows(cb, 0)',
  'if not target[0]:',
  "    print(json.dumps({'ok': False, 'reason': 'window-not-found'}))",
  'else:',
  '    hwnd = target[0]',
  '    user32.ShowWindow(hwnd, 3)',
  '    user32.SetForegroundWindow(hwnd)',
  '    time.sleep(1.2)',
  '    r = w.RECT()',
  '    user32.GetWindowRect(hwnd, ctypes.byref(r))',
  "    print(json.dumps({'ok': True, 'hwnd': int(hwnd), 'rect': [r.left, r.top, r.right, r.bottom]}))",
].join('\n')

function maximizeMiniappWindow(): Record<string, unknown> {
  const result = spawnSync('py', ['-3', '-c', DEVTOOLS_FOCUS_PY], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25_000,
  })
  const stdout = String(result.stdout ?? '').trim()
  const line =
    stdout
      .split(/\r?\n/)
      .filter((item) => item.trim() !== '')
      .pop() ?? ''
  try {
    return JSON.parse(line) as Record<string, unknown>
  } catch {
    return { ok: false, reason: 'focus-parse-failed', stdout: stdout.slice(0, 200) }
  }
}

function readPngSize(file: string): { width: number; height: number } {
  const buffer = readFileSync(file)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

async function readMiniRoute(mini: MiniProgram): Promise<string> {
  const route = await withMini(() =>
    mini.evaluate(() => {
      const pages = getCurrentPages()
      return pages.length > 0 ? ((pages[pages.length - 1]?.route as string | undefined) ?? '') : ''
    }),
  )
  return String(route).replace(/^\/+|\/+$/g, '')
}
async function waitMiniRoute(
  mini: MiniProgram,
  expected: string,
  timeoutMs: number,
): Promise<void> {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < timeoutMs) {
    try {
      last = await readMiniRoute(mini)
      if (last === expected) return
    } catch {
      /* page transition */
    }
    await sleep(250)
  }
  throw new Error(`miniapp route timeout: expected=${expected} got=${last}`)
}
async function waitMiniPageData(
  mini: MiniProgram,
  predicate: (data: Record<string, unknown>) => boolean,
  description: string,
  timeoutMs = 45_000,
): Promise<Record<string, unknown>> {
  const started = Date.now()
  let last: Record<string, unknown> = {}
  while (Date.now() - started < timeoutMs) {
    try {
      const page = await withMini(() => mini.currentPage())
      last = await withMini(() => page.data())
      if (predicate(last)) return last
    } catch {
      /* page transition */
    }
    await sleep(250)
  }
  throw new Error(
    `miniapp page data timeout (${description}): ${JSON.stringify(last).slice(0, 500)}`,
  )
}
async function callMiniPageMethod(
  mini: MiniProgram,
  method: string,
  ...args: unknown[]
): Promise<void> {
  await withMini(() =>
    mini.evaluate(
      (methodName: string, methodArgs: unknown[]) => {
        const pages = getCurrentPages()
        const current = pages[pages.length - 1] as unknown as Record<string, unknown>
        const fn = current?.[methodName]
        if (typeof fn !== 'function') throw new TypeError(`page method missing: ${methodName}`)
        ;(fn as (...fnArgs: unknown[]) => unknown).apply(current, methodArgs)
        return true
      },
      method,
      args,
    ),
  )
}
async function miniHomeEntryKeys(mini: MiniProgram): Promise<string[]> {
  const page = await withMini(() => mini.currentPage())
  const data = await withMini(() => page.data())
  const entries = Array.isArray(data.menuEntries)
    ? (data.menuEntries as Array<{ pageKey?: string }>)
    : []
  return entries.map((entry) => entry.pageKey ?? '')
}
async function screenshotMini(name: string): Promise<number> {
  if (miniProgram === null) throw new Error('miniapp not ready')
  const local = path.join(SHOTS_DIR, `${name}.png`)
  await withMini(() => miniProgram!.screenshot({ path: local }))
  const bytes = statSync(local).size
  mark('miniapp.screenshot', { name, bytes })
  return bytes
}

async function startMiniShots(): Promise<void> {
  miniCapture.stopping = false
  miniCaptureLoop = (async () => {
    while (!miniCapture.stopping) {
      if (miniProgram === null) break
      const file = path.join(MINI_SHOTS_DIR, `m-${String(miniShots.length).padStart(5, '0')}.png`)
      const started = Date.now()
      const program = miniProgram
      try {
        await withMini(() => program.screenshot({ path: file }))
        const ended = Date.now()
        miniShots.push({ at: Math.round((started + ended) / 2), file, bytes: statSync(file).size })
      } catch (error) {
        mark('miniapp.shot.failed', {
          error: error instanceof Error ? error.message : String(error),
        })
        await sleep(120)
      }
      await sleep(30)
    }
  })()
  const waitStart = Date.now()
  while (miniShots.length === 0 && Date.now() - waitStart < 15_000) await sleep(100)
  if (miniShots.length === 0) throw new Error('miniapp screenshot loop produced no frames')
  mark('miniapp.capture.start', { firstShotAt: miniShots[0]?.at ?? null })
}
async function stopMiniShots(): Promise<void> {
  miniCapture.stopping = true
  if (miniCaptureLoop !== null) {
    await miniCaptureLoop
    miniCaptureLoop = null
  }
}
let miniappVideoStartWall = 0
let miniappVideoEndWall = 0
let miniappVideoBuilt = false
function buildMiniappVideo(): void {
  if (miniappVideoBuilt || miniShots.length === 0) return
  const first = miniShots[0]
  const last = miniShots[miniShots.length - 1]
  if (first === undefined || last === undefined) return
  miniappVideoStartWall = first.at
  miniappVideoEndWall = last.at + 300
  const durationMs = Math.max(300, miniappVideoEndWall - miniappVideoStartWall)
  const slots = Math.max(1, Math.round((durationMs / 1000) * MINI_VIDEO_FIXED))
  rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
  mkdirSync(MINI_FIXED_DIR, { recursive: true })
  let cursor = 0
  for (let i = 0; i < slots; i++) {
    const t = miniappVideoStartWall + (i * 1000) / MINI_VIDEO_FIXED
    for (;;) {
      const next = miniShots[cursor + 1]
      if (next === undefined || next.at > t) break
      cursor += 1
    }
    const shot = miniShots[cursor]
    if (shot === undefined) break
    copyFileSync(shot.file, path.join(MINI_FIXED_DIR, `f${String(i).padStart(5, '0')}.png`))
  }
  const out = path.join(MINIAPP_RAW_DIR, 'miniapp-screen.mp4')
  const result = spawnSync(
    FFMPEG,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      String(MINI_VIDEO_FIXED),
      '-i',
      path.join(MINI_FIXED_DIR, 'f%05d.png'),
      '-vf',
      'scale=356:770:flags=lanczos,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(MINI_VIDEO_FIXED),
      '-movflags',
      '+faststart',
      out,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  )
  if (result.status !== 0) {
    throw new Error(`miniapp video encode failed: ${String(result.stderr ?? '').slice(0, 300)}`)
  }
  rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
  miniappVideoBuilt = true
  const capture = {
    fps: MINI_VIDEO_FIXED,
    videoStartAt: miniappVideoStartWall,
    videoEndAt: miniappVideoEndWall,
    shotCount: miniShots.length,
    averageFps: Number((miniShots.length / Math.max(0.001, durationMs / 1000)).toFixed(2)),
    shots: miniShots.map((shot) => ({
      at: shot.at,
      file: path.relative(REPO, shot.file).replaceAll('\\', '/'),
      bytes: shot.bytes,
    })),
  }
  writeFileSync(path.join(MINIAPP_RAW_DIR, 'capture.json'), `${JSON.stringify(capture, null, 2)}\n`)
  mark('miniapp.video.built', {
    shots: miniShots.length,
    averageFps: capture.averageFps,
    bytes: statSync(out).size,
    startAt: miniappVideoStartWall,
    endAt: miniappVideoEndWall,
  })
}

interface S19Checks {
  accountUserName: string
  accountUserId: string
  rootUserName: string
  miniappEntryKeysBefore: string[]
  miniappAboutOpened: boolean
  miniappAboutRoute: string
  roleMenusBefore: string[]
  revokeSaveCode: number
  revokeSaveMethod: string
  roleMenusAfterRemove: string[]
  miniappEntryKeysAfterRemove: string[]
  entryDisappeared: boolean
  miniappPermissionsRefreshed: boolean
  directOpenAboutRoute: string
  directOpenAboutBlocked: boolean
  restoreSaveCode: number
  restoreSaveMethod: string
  roleMenusAfterRestore: string[]
  miniappEntryKeysAfterRestore: string[]
  entryRestored: boolean
  miniShotWidth: number
  miniShotHeight: number
  miniShotCount: number
  miniCaptureFps: number
  miniVideoBytes: number
  webRawBytes: number
  roleStateRestored: boolean
}
const checks: S19Checks = {
  accountUserName: b.userName,
  accountUserId: b.userId,
  rootUserName: '',
  miniappEntryKeysBefore: [],
  miniappAboutOpened: false,
  miniappAboutRoute: '',
  roleMenusBefore: [],
  revokeSaveCode: 0,
  revokeSaveMethod: '',
  roleMenusAfterRemove: [],
  miniappEntryKeysAfterRemove: [],
  entryDisappeared: false,
  miniappPermissionsRefreshed: false,
  directOpenAboutRoute: '',
  directOpenAboutBlocked: false,
  restoreSaveCode: 0,
  restoreSaveMethod: '',
  roleMenusAfterRestore: [],
  miniappEntryKeysAfterRestore: [],
  entryRestored: false,
  miniShotWidth: 0,
  miniShotHeight: 0,
  miniShotCount: 0,
  miniCaptureFps: 0,
  miniVideoBytes: 0,
  webRawBytes: 0,
  roleStateRestored: false,
}
let hadFailure = false
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let captured: ReturnType<typeof captureEnvelopes> | null = null

function cleanupHandles(): {
  browser: Awaited<ReturnType<typeof chromium.launch>> | null
  context: BrowserContext | null
  page: Page | null
  miniProgram: MiniProgram | null
} {
  return { browser, context, page, miniProgram }
}

async function roleFixtureMenus(): Promise<string[]> {
  return withPg(async (pg) => {
    const result = await pg.query<{ name: string }>(
      `SELECT m.name FROM sys_role_menu rm JOIN sys_menu m ON m.id = rm.menu_id
       WHERE rm.role_id = $1 AND m.name IN ('MiniAppDemo','MiniAppAbout') ORDER BY m.name`,
      [APP_USER_ROLE],
    )
    return result.rows.map((row) => row.name)
  })
}
async function ensureFixtureGranted(): Promise<void> {
  await withPg(async (pg) => {
    for (const name of ['MiniAppDemo', 'MiniAppAbout']) {
      const menu = await pg.query<{ id: string }>(
        'SELECT id FROM sys_menu WHERE name = $1 LIMIT 1',
        [name],
      )
      const menuId = menu.rows[0]?.id
      if (!menuId) throw new Error(`菜单 fixture 缺失：${name}（先运行 setup-s19-fixtures.ts）`)
      const exists = await pg.query(
        'SELECT 1 FROM sys_role_menu WHERE role_id = $1 AND menu_id = $2 LIMIT 1',
        [APP_USER_ROLE, menuId],
      )
      if (exists.rowCount === 0) {
        await pg.query('INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)', [
          APP_USER_ROLE,
          menuId,
        ])
      }
    }
  })
  await withRedis(async (client) => {
    await client.del(rolePermissionsKey(APP_USER_ROLE))
  })
}

async function ensureAboutVisible(p: Page): Promise<Locator> {
  const textsBefore = await p.locator('.w-tree-node-content__text').allTextContents()
  const aboutCount = textsBefore.filter((text) => text.trim() === '关于').length
  if (aboutCount <= 1) {
    const catalog = p
      .locator('.w-tree-node-content__text')
      .filter({ hasText: '小程序演示' })
      .last()
      .locator('xpath=ancestor::*[contains(@class,"w-tree-node--checkable")][1]')
    await catalog.locator('.w-tree-node-switcher').first().click()
    await p.waitForTimeout(800)
  }
  const nodes = await p.locator('.w-tree-node-content__text').allTextContents()
  mark('web.tree.nodes', { nodes: nodes.map((text) => text.trim()) })
  return p
    .locator('.w-tree-node-content__text')
    .filter({ hasText: '关于' })
    .last()
    .locator('xpath=ancestor::*[contains(@class,"w-tree-node--checkable")][1]')
}
async function openRoleEditor(p: Page): Promise<void> {
  await p
    .locator('tbody tr')
    .filter({ hasText: 'app-user' })
    .first()
    .locator('button')
    .filter({ hasText: '编辑' })
    .first()
    .click()
  await p.locator('.w-drawer').waitFor({ state: 'visible', timeout: 15_000 })
  await p.waitForTimeout(900)
}
async function setAboutGrant(p: Page, grant: boolean): Promise<{ code: number; method: string }> {
  if (captured === null) throw new Error('captured missing')
  const node = await ensureAboutVisible(p)
  const checkbox = node.locator('.w-checkbox').first()
  const className = (await checkbox.getAttribute('class')) ?? ''
  const checked = className.includes('w-checkbox--checked')
  mark('web.about.toggle', { grant, before: checked })
  if (checked !== grant) {
    await checkbox.click()
    await p.waitForTimeout(500)
  }
  const afterClass = (await checkbox.getAttribute('class')) ?? ''
  if (afterClass.includes('w-checkbox--checked') !== grant) {
    throw new Error(`菜单「关于」勾选状态未达到预期（want=${grant}）`)
  }
  const fromIndex = captured.entries.length
  await p.locator('.w-drawer button').filter({ hasText: '确定' }).first().click()
  const hit = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.includes('/system/role') && entry.method === 'PUT' && entry.code === 20000,
    20_000,
    fromIndex,
  )
  await p.waitForTimeout(1100)
  await expect(p.locator('.w-drawer'), '角色抽屉保存后未关闭').toBeHidden({ timeout: 15_000 })
  return { code: hit.code ?? 0, method: hit.method }
}
async function openAboutEntry(): Promise<boolean> {
  if (miniProgram === null) throw new Error('miniapp missing')
  const homePage = await withMini(() => miniProgram!.currentPage())
  const data = await withMini(() => homePage.data())
  const entries = Array.isArray(data.menuEntries)
    ? (data.menuEntries as Array<Record<string, unknown>>)
    : []
  const entry = entries.find((item) => item.pageKey === 'miniapp/about')
  if (!entry) return false
  // automator 的 WXML 选择器看不到 PageShell 内的节点；改为在页面上下文调用首页入口的
  // 同一个 openEntry(entry) 处理器（内部真实 wx.navigateTo），由真实 About 页完成导航。
  const payload = {
    pageKey: entry.pageKey,
    route: entry.route,
    titleKey: entry.titleKey,
    fallbackTitle: entry.fallbackTitle,
  }
  try {
    await withMini(() =>
      miniProgram!.evaluate((entryArg: Record<string, unknown>) => {
        const pages = getCurrentPages()
        const current = pages[pages.length - 1] as unknown as Record<string, unknown>
        const fn = current?.openEntry
        if (typeof fn !== 'function') throw new TypeError('openEntry missing')
        ;(fn as (entry: unknown) => unknown)(entryArg)
        return true
      }, payload),
    )
    await sleep(1500)
    return (await readMiniRoute(miniProgram)) === 'pages/about/index'
  } catch (error) {
    mark('miniapp.openEntry.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}
async function switchTab(url: string): Promise<void> {
  if (miniProgram === null) throw new Error('miniapp missing')
  await withMini(() => miniProgram!.switchTab(url))
  await sleep(1200)
}

async function main(): Promise<void> {
  if (DEVTOOLS_CLI === undefined) throw new Error('未找到微信开发者工具 CLI')
  mark('run.start', { scenario: 'S19-miniapp-dynamic-menu', account: b.userName })
  await ensureFixtureGranted()

  // ── 1. Miniapp（微信开发者工具模拟器，非真微信）：B 登录 → 首页出现动态入口 ─────────────
  const requireFromMiniapp = createRequire(path.join(MINIAPP_PROJECT, 'package.json'))
  const automatorPkg = requireFromMiniapp.resolve('@weapp-vite/miniprogram-automator/package.json')
  const { Automator } = (await import(
    pathToFileURL(path.join(path.dirname(automatorPkg), 'dist/index.mjs')).href
  )) as { Automator: AutomatorCtor }
  mark('miniapp.launch.start')
  const launchStarted = Date.now()
  const program = await new Automator().launch({
    cliPath: DEVTOOLS_CLI,
    projectPath: MINIAPP_PROJECT,
    timeout: 180_000,
  })
  miniProgram = program
  mark('miniapp.launched', { ms: Date.now() - launchStarted })
  const focus = maximizeMiniappWindow()
  mark('miniapp.window.maximized', focus)
  if (focus.ok !== true) throw new Error(`无法最大化 DevTools 窗口：${JSON.stringify(focus)}`)
  await sleep(900)
  await program.callWxMethod('clearStorageSync')
  await program.reLaunch('/pages/login/index')
  await waitMiniRoute(program, 'pages/login/index', 20_000)
  await waitMiniPageData(
    program,
    (data) => data.capabilitiesState === 'ready',
    'miniapp login capabilities',
    45_000,
  )
  await callMiniPageMethod(program, 'switchLoginMode', 'password')
  await sleep(450)
  await waitMiniPageData(
    program,
    (data) => data.loginMode === 'password',
    'miniapp password mode',
    10_000,
  )
  await callMiniPageMethod(program, 'handleIdentifierInput', { detail: { value: b.userName } })
  await sleep(250)
  await callMiniPageMethod(program, 'handlePasswordInput', { detail: { value: b.password } })
  await sleep(250)
  await callMiniPageMethod(program, 'toggleAgreement')
  await sleep(350)
  await waitMiniPageData(
    program,
    (data) => data.canSubmitPassword === true,
    'miniapp canSubmitPassword',
    10_000,
  )
  await callMiniPageMethod(program, 'handlePasswordLogin')
  await waitMiniRoute(program, 'pages/home/index', 60_000)
  await waitMiniPageData(
    program,
    (data) => Array.isArray(data.menuEntries) && data.menuEntries.length > 0,
    'miniapp home menu entry',
    20_000,
  )
  await sleep(1200)
  checks.miniappEntryKeysBefore = await miniHomeEntryKeys(program)
  mark('miniapp.home.entry', { entries: checks.miniappEntryKeysBefore })
  await screenshotMini('01-miniapp-home-entry')
  const firstShotPath = path.join(SHOTS_DIR, '01-miniapp-home-entry.png')
  const shotSize = readPngSize(firstShotPath)
  checks.miniShotWidth = shotSize.width
  checks.miniShotHeight = shotSize.height
  if (shotSize.width < 300 || shotSize.height < 600) {
    throw new Error(`Miniapp 截图尺寸异常（${shotSize.width}×${shotSize.height}）`)
  }

  // ── 2. Web root A（录制 context）：角色管理 → app-user → 编辑抽屉（展开「关于」）────────
  browser = await chromium.launch({ headless: true, args: [`--user-agent=${SIGN_USER_AGENT}`] })
  const webContextWall = Date.now()
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  page = await context.newPage()
  await loginViaUI(page)
  checks.rootUserName = 'admin'
  await navigateInApp(page, '/system/role')
  await page.waitForTimeout(1500)
  captured = captureEnvelopes(page, { origin: WEB_ORIGIN })
  mark('web.role.page', { wall: new Date(webContextWall).toISOString() })
  await page.locator('form input').first().fill('app-user')
  await page.locator('[data-testid=table-query-search]').first().click()
  await page.waitForTimeout(1200)
  await openRoleEditor(page)
  await ensureAboutVisible(page)
  checks.roleMenusBefore = await roleFixtureMenus()
  mark('web.role.before', { roleMenus: checks.roleMenusBefore })
  await page.waitForTimeout(600)

  // ── 3. 开始录制 Miniapp 截图序列 → flow.start ──────────────────────────────────────────
  await startMiniShots()
  await sleep(1400)
  const flowStartWall = Date.now()
  mark('flow.start', { webContextWall, flowStartWall })

  // ── 4. B 打开动态入口「关于」→ 返回首页 ────────────────────────────────────────────────
  const openedBefore = await openAboutEntry()
  checks.miniappAboutOpened = openedBefore
  checks.miniappAboutRoute = await readMiniRoute(program)
  mark('miniapp.about.opened', { opened: openedBefore, route: checks.miniappAboutRoute })
  if (!openedBefore) throw new Error('Miniapp 未能打开动态入口「关于」')
  await sleep(1400)
  await screenshotMini('02-miniapp-about-opened')
  await switchTab('/pages/home/index')
  await sleep(1000)

  // ── 5. A 在角色编辑器取消勾选「关于」并保存 ─────────────────────────────────────────────
  mark('web.role.revoke.start')
  const revoke = await setAboutGrant(page, false)
  checks.revokeSaveCode = revoke.code
  checks.revokeSaveMethod = revoke.method
  checks.roleMenusAfterRemove = await roleFixtureMenus()
  mark('web.role.revoked', { roleMenus: checks.roleMenusAfterRemove, code: revoke.code })

  // ── 6. B 切到「我的」再回首页（受保护请求触发权限重拉）→ 入口消失 ──────────────────────
  await switchTab('/pages/profile/index')
  await sleep(1800)
  await switchTab('/pages/home/index')
  let afterRemoveKeys: string[] = []
  for (let i = 0; i < 40; i++) {
    afterRemoveKeys = await miniHomeEntryKeys(program)
    if (afterRemoveKeys.length === 0) break
    await sleep(350)
  }
  checks.miniappEntryKeysAfterRemove = afterRemoveKeys
  checks.entryDisappeared =
    checks.miniappEntryKeysAfterRemove.length === 0 && checks.roleMenusAfterRemove.length === 0
  checks.miniappPermissionsRefreshed = checks.miniappEntryKeysAfterRemove.length === 0
  mark('miniapp.entry.removed', {
    entries: checks.miniappEntryKeysAfterRemove,
    roleMenus: checks.roleMenusAfterRemove,
  })
  await sleep(1200)
  await screenshotMini('03-miniapp-home-entry-removed')
  if (!checks.entryDisappeared) throw new Error('A 移除菜单后 Miniapp 入口未消失')

  // ── 7. B 直接 reLaunch /pages/about/index → 页面守卫应拦回首页 ─────────────────────────
  await withMini(() => program.reLaunch('/pages/about/index'))
  let directRoute = ''
  for (let i = 0; i < 24; i++) {
    await sleep(300)
    directRoute = await readMiniRoute(program)
    if (directRoute === 'pages/home/index') break
  }
  checks.directOpenAboutRoute = directRoute
  checks.directOpenAboutBlocked = directRoute !== 'pages/about/index'
  mark('miniapp.direct-open', { route: directRoute, blocked: checks.directOpenAboutBlocked })
  await sleep(900)
  await screenshotMini('04-miniapp-direct-open-blocked')
  if (!checks.directOpenAboutBlocked) throw new Error('移除菜单后直接打开关于页未被守卫拦截')

  // ── 8. A 恢复勾选「关于」并保存 → B 权限重拉 → 入口恢复 ─────────────────────────────────
  mark('web.role.restore.start')
  await switchTab('/pages/home/index')
  await openRoleEditor(page)
  const restore = await setAboutGrant(page, true)
  checks.restoreSaveCode = restore.code
  checks.restoreSaveMethod = restore.method
  checks.roleMenusAfterRestore = await roleFixtureMenus()
  mark('web.role.restored', { roleMenus: checks.roleMenusAfterRestore, code: restore.code })
  await switchTab('/pages/profile/index')
  await sleep(1800)
  await switchTab('/pages/home/index')
  let afterRestoreKeys: string[] = []
  for (let i = 0; i < 40; i++) {
    afterRestoreKeys = await miniHomeEntryKeys(program)
    if (afterRestoreKeys.includes('miniapp/about')) break
    await sleep(350)
  }
  checks.miniappEntryKeysAfterRestore = afterRestoreKeys
  checks.entryRestored =
    checks.miniappEntryKeysAfterRestore.includes('miniapp/about') &&
    checks.roleMenusAfterRestore.includes('MiniAppAbout') &&
    checks.roleMenusAfterRestore.includes('MiniAppDemo')
  checks.roleStateRestored =
    checks.roleMenusAfterRestore.length === 2 && checks.roleMenusBefore.length === 2
  mark('miniapp.entry.restored', {
    entries: checks.miniappEntryKeysAfterRestore,
    roleMenus: checks.roleMenusAfterRestore,
  })
  await sleep(1400)
  await screenshotMini('05-miniapp-home-entry-restored')
  if (!checks.entryRestored) throw new Error('A 恢复菜单后 Miniapp 入口未恢复')
  await sleep(900)
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
try {
  const handles = cleanupHandles()
  await stopMiniShots()
  try {
    buildMiniappVideo()
    checks.miniShotCount = miniShots.length
    checks.miniCaptureFps = Number(
      (
        miniShots.length / Math.max(0.001, (miniappVideoEndWall - miniappVideoStartWall) / 1000)
      ).toFixed(2),
    )
    checks.miniVideoBytes = existsSync(path.join(MINIAPP_RAW_DIR, 'miniapp-screen.mp4'))
      ? statSync(path.join(MINIAPP_RAW_DIR, 'miniapp-screen.mp4')).size
      : 0
  } catch (error) {
    hadFailure = true
    mark('miniapp.video.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  if (handles.context !== null && handles.page !== null) {
    const video = handles.page.video()
    await handles.context.close().catch(() => undefined)
    if (video) {
      const rawPath = await video.path().catch(() => '')
      const target = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
      if (rawPath && existsSync(rawPath) && rawPath !== target) {
        try {
          copyFileSync(rawPath, target)
        } catch {
          /* keep existing */
        }
      }
      checks.webRawBytes = existsSync(target) ? statSync(target).size : 0
    }
    context = null
    page = null
  }
  if (handles.browser !== null) {
    await handles.browser.close().catch(() => undefined)
    browser = null
  }
  if (handles.miniProgram !== null) {
    await handles.miniProgram.close().catch(() => undefined)
    miniProgram = null
  }
  // 若录制中途失败导致角色菜单未恢复，cleanup 用 fixture 恢复（不参与演示证据）
  try {
    const menus = await roleFixtureMenus()
    if (!menus.includes('MiniAppAbout') || !menus.includes('MiniAppDemo')) {
      await ensureFixtureGranted()
      checks.roleMenusAfterRestore = await roleFixtureMenus()
      checks.roleStateRestored = checks.roleMenusAfterRestore.length === 2
      mark('cleanup.role.restored', { roleMenus: checks.roleMenusAfterRestore })
    }
  } catch (error) {
    mark('cleanup.role.restore.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S19-miniapp-dynamic-menu',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        account: { userName: b.userName, userId: b.userId },
        rootUserName: checks.rootUserName,
        web: {
          origin: WEB_ORIGIN,
          viewport: '1440x900',
          raw: 'web-raw/web-1440x900.webm',
          bytes: checks.webRawBytes,
        },
        miniapp: {
          raw: 'miniapp-raw/miniapp-screen.mp4',
          shots: 'miniapp-raw/shots',
          shotCount: checks.miniShotCount,
          averageFps: checks.miniCaptureFps,
          bytes: checks.miniVideoBytes,
          runtime: '微信开发者工具模拟器（非真微信）；automator 逐帧截图重采样 15fps',
        },
        events: 'events.json',
        checks,
      },
      null,
      2,
    )}\n`,
  )
  mark('run.end', { ok: !hadFailure })
} catch (cleanupError) {
  console.error('cleanup failed', cleanupError)
  hadFailure = true
}
if (hadFailure) process.exitCode = 1
