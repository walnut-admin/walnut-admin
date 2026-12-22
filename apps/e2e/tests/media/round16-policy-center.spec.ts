import type { Page } from '@playwright/test'
/**
 * Round16 V-01 · Policy Center 策略中心五页签：真实 UI 截图 + 录屏（只读 / 取消，无写入）。
 * 全新设备真实 UI 登录 → 应用内进入 /system/policy-center → 目录（折叠 / 筛选 / FamilyEditor 取消 /
 * client-policy）→ 历史与回滚 → 模式（弹窗选 observe 后取消）→ 限时例外 → 仿真干跑。
 * 入库资产在 apps/docs/src/public/media/round16/policy-center/，raw / 清单 / 日志在
 * verification-artifacts/round16/media-policy/；环境、逐图说明与限制见 round16/README.md。
 * 运行（仓库根）：$env:E2E_MEDIA_CAPTURE='1'; node apps/e2e/scripts/run.ts --project=media tests/media/round16-policy-center.spec.ts
 * 选择器：Naive UI 在 admin 被设为 `cls-prefix="w"`（w-tabs-tab 等）；页签另有 data-name。改 UI 需同步。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  newBrowserContext,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { loginViaUI, navigateInApp } from '../../lib/ui.ts'
import { REPO_ROOT } from '../../scripts/env.ts'
import { test } from '../fixtures.ts'

const ASSET_DIR = path.join(REPO_ROOT, 'apps/docs/src/public/media/round16/policy-center')
const EVIDENCE_DIR = path.join(REPO_ROOT, 'verification-artifacts/round16/media-policy')
const RAW_DIR = path.join(EVIDENCE_DIR, 'raw')
const VIDEO_DIR = path.join(RAW_DIR, 'video')
const MANIFEST_FILE = path.join(EVIDENCE_DIR, 'capture-manifest.json')
const VIEWPORT = { width: 1440, height: 900 }
const MP4_NAME = 'policy-center-walkthrough.mp4'
const POSTER_NAME = 'policy-center-walkthrough-poster.png'
const FFMPEG_CANDIDATES = [
  path.join(REPO_ROOT, 'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe'),
  'ffmpeg',
]

interface ShotRecord {
  name: string
  path: string
  description: string
  bytes: number
  sha256: string
}

const shots: ShotRecord[] = []

function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function relativeToRepo(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/')
}

function gitHead(): string {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
}

async function capture(page: Page, name: string, description: string): Promise<void> {
  const file = path.join(ASSET_DIR, `${name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  shots.push({
    name: `${name}.png`,
    path: relativeToRepo(file),
    description,
    bytes: statSync(file).size,
    sha256: sha256File(file),
  })
}

async function scrollToTop(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, 0))
}

async function goTab(
  page: Page,
  name: 'catalog' | 'revisions' | 'modes' | 'exceptions' | 'simulate',
) {
  await page.locator(`.w-tabs-tab[data-name="${name}"]`).click()
  await page.waitForTimeout(1100)
}

/** 策略目录的「策略族」筛选：打开可搜索下拉 → 输入 key 过滤虚拟列表 → 选中 → 应用筛选。 */
async function filterByFamily(page: Page, key: string): Promise<void> {
  const pane = page.locator('.w-tab-pane:visible')
  await pane.locator('.w-base-selection').first().click()
  await page.waitForTimeout(400)
  await page.keyboard.type(key, { delay: 12 })
  await page.waitForTimeout(500)
  await page.locator('.w-base-select-option:visible').filter({ hasText: key }).first().click()
  await page.waitForTimeout(350)
  await pane.getByRole('button', { name: '应用筛选' }).click()
  await pane
    .locator('.w-data-table-tbody .w-data-table-tr')
    .filter({ hasText: key })
    .first()
    .waitFor({ timeout: 20_000 })
  await page.waitForTimeout(1000)
}

async function resetFamilyFilter(page: Page): Promise<void> {
  const pane = page.locator('.w-tab-pane:visible')
  await pane.getByRole('button', { name: '重置' }).click()
  await page.waitForTimeout(1400)
}

/** 找一个带 libx264 的 ffmpeg（找不到返回 null，由调用方降级为仅 raw webm）。 */
function resolveFfmpeg(): string | null {
  for (const candidate of FFMPEG_CANDIDATES) {
    if (candidate === 'ffmpeg') {
      const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
      if (probe.status === 0) return 'ffmpeg'
      continue
    }
    if (existsSync(candidate)) return candidate
  }
  return null
}

function parseDurationSeconds(file: string, ffmpeg: string): number | null {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' })
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(`${result.stderr ?? ''}`)
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

test('round16 V-01 · Policy Center 五页签：截图 + 真实流程录屏（只读 / 取消）', async ({
  browser,
}) => {
  test.setTimeout(360_000)
  mkdirSync(ASSET_DIR, { recursive: true })
  mkdirSync(VIDEO_DIR, { recursive: true })
  for (const entry of readdirSync(VIDEO_DIR)) {
    if (entry.endsWith('.webm')) rmSync(path.join(VIDEO_DIR, entry), { force: true })
  }

  const realIp = uniqueLocalIp()
  const recordStart = Date.now()
  const context = await newBrowserContext(browser, {
    realIp,
    viewport: VIEWPORT,
    video: { dir: VIDEO_DIR, size: VIEWPORT },
  })
  const page = await context.newPage()
  const video = page.video()
  const facts: Record<string, unknown> = {}
  let enteredAt = 0
  let finishedAt = 0

  try {
    // ── 真实 UI 登录（全新设备：CAP + MFA）→ 应用内进入策略中心 ─────────────────────────
    await loginViaUI(page)
    const deviceId = await resolveDeviceId(page)
    trackDevice(deviceId)

    await navigateInApp(page, '/system/policy-center')
    await page.waitForURL((url) => url.pathname === '/system/policy-center', { timeout: 20_000 })
    await page.getByRole('heading', { name: '策略中心' }).waitFor({ timeout: 30_000 })
    await page
      .getByText(/目录版本 v\d/)
      .first()
      .waitFor({ timeout: 30_000 })
    await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .first()
      .waitFor({ timeout: 30_000 })
    await page.waitForTimeout(1500)

    // ── 0. 目录事实（版本 / hash / 行数 / 分组）─────────────────────────────────────────
    facts.url = page.url()
    facts.catalogVersion = (
      (await page
        .getByText(/目录版本 v\d/)
        .first()
        .textContent()) ?? ''
    ).trim()
    facts.catalogHash = (
      (await page
        .getByText(/目录哈希/)
        .first()
        .textContent()) ?? ''
    ).trim()
    facts.catalogRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    facts.catalogGroups = await page
      .locator('.w-tab-pane:visible .w-collapse-item__header')
      .allInnerTexts()

    // 录屏裁剪锚点：录屏从 context 创建开始（含登录页），成片从这里之前 ~0.8s 开始。
    enteredAt = Date.now()
    await page.waitForTimeout(1000)

    // ── 1. 策略目录：折叠只读组 → 露出「有界可调」可编辑族 ─────────────────────────────
    await page
      .locator('.w-tab-pane:visible .w-collapse-item__header')
      .filter({ hasText: '不变量 / 只读' })
      .first()
      .click()
    await page.waitForTimeout(1100)
    await capture(
      page,
      '01-catalog-overview',
      '策略目录与有效值：目录 v1.5.0 / 37 descriptors / 44 行；折叠「不变量 / 只读」后展示「有界可调」可编辑策略族',
    )

    // ── 2. 筛选 auth.risk.thresholds → 打开 FamilyEditor（不保存，取消）────────────────
    await filterByFamily(page, 'auth.risk.thresholds')
    facts.riskThresholdRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    await scrollToTop(page)
    await page.waitForTimeout(300)
    await capture(
      page,
      '02-catalog-filter-risk-thresholds',
      '策略目录：按策略族 auth.risk.thresholds 筛选后的有效值行（含 v0 / 强制 / 来源）',
    )

    await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .getByRole('button', { name: '编辑' })
      .first()
      .click()
    const drawer = page.locator('.w-drawer').filter({ hasText: '编辑策略族值' })
    await drawer.waitFor({ timeout: 15_000 })
    await page.waitForTimeout(1300)
    facts.editorTitle = (
      (await drawer.locator('.w-drawer-header').first().textContent()) ?? ''
    ).trim()
    await capture(
      page,
      '03-family-editor-risk-thresholds',
      'FamilyEditor「编辑策略族值」抽屉：auth.risk.thresholds 结构化表单 + 当前有效值 / Schema / 变更原因（取消关闭，未保存）',
    )
    await drawer.getByRole('button', { name: '取消' }).click()
    await drawer.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
    await page.waitForTimeout(800)

    // ── 3. 重置筛选 → 筛选 auth.client-policy（8 个端策略行）────────────────────────────
    await resetFamilyFilter(page)
    await filterByFamily(page, 'auth.client-policy')
    facts.clientPolicyRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    await scrollToTop(page)
    await page.waitForTimeout(300)
    await capture(
      page,
      '04-catalog-client-policy',
      '策略目录：按策略族 auth.client-policy 筛选后展示 8 个端策略行（只读，由认证策略页专用端点维护）',
    )
    await resetFamilyFilter(page)

    // ── 4. 历史与回滚（当前基线：空态 + 完整筛选区）────────────────────────────────────
    await goTab(page, 'revisions')
    await page
      .locator(
        '.w-tab-pane:visible .w-empty, .w-tab-pane:visible .w-data-table-tbody .w-data-table-tr',
      )
      .first()
      .waitFor({ timeout: 20_000 })
    await page.waitForTimeout(900)
    facts.revisionRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    facts.revisionsEmpty = await page.locator('.w-tab-pane:visible .w-empty').allInnerTexts()
    await scrollToTop(page)
    await capture(
      page,
      '05-revisions-empty',
      '历史与回滚：筛选区（策略族 / 历史类型 / 作用域键 / 操作人 / 起止时间）+ 空态「暂无数据」（基线无 revision）',
    )

    // ── 5. 模式：5 行 → 打开「调整策略模式」→ 选「观察」显示到期时间 → 取消 ──────────────
    await goTab(page, 'modes')
    await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .first()
      .waitFor({ timeout: 20_000 })
    await page.waitForTimeout(900)
    facts.modeRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    facts.modeRowKeys = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr [data-col-key="policy"]')
      .allInnerTexts()
      .catch(() => [])
    await scrollToTop(page)
    await capture(
      page,
      '06-modes',
      '模式：5 个允许 observe 的 preview 策略族（配置模式 / 生效模式 / 到期时间 / 调整模式）',
    )

    await page
      .locator('.w-tab-pane:visible')
      .getByRole('button', { name: '调整模式' })
      .first()
      .click()
    const modeDialog = page.locator('.w-modal').filter({ hasText: '调整策略模式' })
    await modeDialog.waitFor({ timeout: 15_000 })
    await page.waitForTimeout(900)
    await modeDialog.getByText('观察', { exact: true }).first().click()
    await page.waitForTimeout(1000)
    facts.modeDialogObserve = ((await modeDialog.textContent()) ?? '').slice(0, 800)
    await capture(
      page,
      '07-mode-dialog-observe',
      '调整策略模式弹窗：选择「观察」后出现 observe 到期时间 + CAS 期望版本 + 变更原因；点「取消」未写入',
    )
    await modeDialog.getByRole('button', { name: '取消' }).click()
    await modeDialog.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
    await page.waitForTimeout(800)

    // ── 6. 限时例外（当前基线：生效中 0 / 已过期 0）───────────────────────────────────
    await goTab(page, 'exceptions')
    await page
      .getByText(/生效中[:：]/)
      .first()
      .waitFor({ timeout: 20_000 })
    await page.waitForTimeout(900)
    facts.exceptionsText = ((await page.locator('.w-tab-pane:visible').textContent()) ?? '').slice(
      0,
      600,
    )
    await scrollToTop(page)
    await capture(
      page,
      '08-exceptions-empty',
      '限时例外：只读视图，生效中 0 / 已过期 0，空态「当前没有登记的限时例外」',
    )

    // ── 7. 仿真干跑：填 appSettings / loginEntries 草稿 + capabilities → 运行 → 结果 ────
    await goTab(page, 'simulate')
    await page.getByText('策略仿真 / 干跑').first().waitFor({ timeout: 20_000 })
    await page.waitForTimeout(900)
    const simulatePane = page.locator('.w-tab-pane:visible')

    // appSettings 默认展开：app.auth.mfa 当前 methodsRequiredCount=1，草稿改 2 → 应出现「发生变化」样本
    const appSettingsItem = simulatePane
      .locator('.w-collapse-item')
      .filter({ hasText: '策略族值草稿（appSettings）' })
      .first()
    await appSettingsItem
      .locator('textarea')
      .fill('[{"key":"app.auth.mfa","value":{"methodsRequiredCount":2}}]')
    // 展开「登录入口样本」并填一条真实样本
    await simulatePane
      .locator('.w-collapse-item__header')
      .filter({ hasText: '登录入口样本（loginEntries）' })
      .first()
      .click()
    await page.waitForTimeout(700)
    const loginEntriesItem = simulatePane
      .locator('.w-collapse-item')
      .filter({ hasText: '登录入口样本（loginEntries）' })
      .first()
    await loginEntriesItem
      .locator('textarea')
      .fill('[{"realm":"admin","clientType":"admin-web","channel":"opaque"}]')
    // 打开「输出能力视图对比（capabilities）」（第 2 个 switch；第 1 个是默认开启的 matrix）
    await simulatePane.locator('.w-switch').nth(1).click()
    await page.waitForTimeout(800)
    await scrollToTop(page)
    await page.waitForTimeout(400)
    await capture(
      page,
      '09-simulate-form',
      '仿真干跑表单：matrix + capabilities 开关，appSettings 草稿（app.auth.mfa methodsRequiredCount→2）与 loginEntries 样本',
    )

    await simulatePane.getByRole('button', { name: '运行仿真' }).click()
    await simulatePane.getByText('样本总数').first().waitFor({ timeout: 30_000 })
    await page.waitForTimeout(1400)
    facts.simulateRows = await page
      .locator('.w-tab-pane:visible .w-data-table-tbody .w-data-table-tr')
      .count()
    // 摘要卡是 `.grid.grid-cols-2` 下 5 个 div（label + value）；用 textContent 同时保留整页文本
    facts.simulateSummaryCards = await simulatePane
      .locator('.grid.grid-cols-2 > div')
      .allTextContents()
    facts.simulateResultText = ((await simulatePane.textContent()) ?? '').slice(0, 4000)

    await simulatePane.getByText('仿真结果', { exact: true }).scrollIntoViewIfNeeded()
    await page.evaluate(() => window.scrollBy(0, -96))
    await page.waitForTimeout(600)
    await capture(
      page,
      '10-simulate-result',
      '仿真结果：样本总数 / 发生变化 / 变更前允许 / 变更后允许 / 拒绝变化 摘要卡 + 样本决策对比表（只读干跑）',
    )
    await page.waitForTimeout(1200)
  } finally {
    finishedAt = Date.now()
    await context.close()
  }

  // ── 录屏转码：裁掉登录段（含登录页）与末尾静止尾巴 → H.264 / yuv420p / faststart ──────
  // 实测：Playwright 在 `context.close()` 收尾期间还会继续录 ~20s 静止画面（webm 比墙钟长），
  // 所以按墙钟在「最后一次截图 + 3s」处收尾（`-t`），避免成片后半段长时间停在结果页。
  const trimStartSec = Math.max(0, (enteredAt - recordStart) / 1000 - 0.8)
  const rawWebm = video === null ? null : await video.path()
  const rawMeta =
    rawWebm === null
      ? null
      : {
          file: relativeToRepo(rawWebm),
          bytes: statSync(rawWebm).size,
          sha256: sha256File(rawWebm),
        }
  const ffmpeg = resolveFfmpeg()
  const mp4Path = path.join(ASSET_DIR, MP4_NAME)
  const posterPath = path.join(ASSET_DIR, POSTER_NAME)
  let videoInfo: Record<string, unknown> | null = null
  let ffmpegWarning: string | null = null
  const rawDurationSec =
    ffmpeg !== null && rawWebm !== null ? parseDurationSeconds(rawWebm, ffmpeg) : null
  const outputEndSec = Math.min(
    rawDurationSec ?? Number.POSITIVE_INFINITY,
    (finishedAt - recordStart) / 1000 + 3.0,
  )
  const outputDurationSec =
    rawDurationSec === null ? null : Math.max(1, outputEndSec - trimStartSec)

  if (ffmpeg === null) {
    ffmpegWarning =
      '找不到 ffmpeg（libx264）；已保留 raw webm，未生成 MP4。把 ffmpeg 加入 PATH（或放到 round5 tools 路径）后重跑。'
    console.warn(`[round16] ${ffmpegWarning}`)
  } else if (rawWebm === null || outputDurationSec === null) {
    ffmpegWarning = 'Playwright 未返回 video.path()；未生成 MP4。'
    console.warn(`[round16] ${ffmpegWarning}`)
  } else {
    const transcode = spawnSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        trimStartSec.toFixed(2),
        '-i',
        rawWebm,
        '-t',
        outputDurationSec.toFixed(2),
        '-an',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '25',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        mp4Path,
      ],
      { encoding: 'utf8' },
    )
    facts.ffmpegTranscodeExit = transcode.status
    if (transcode.status !== 0) {
      ffmpegWarning = `ffmpeg 转码失败（exit ${transcode.status}）：${(transcode.stderr ?? '').slice(0, 500)}`
      console.warn(`[round16] ${ffmpegWarning}`)
    } else {
      // 解码自检：完整解一遍，有错会非 0 / 输出 error
      const decode = spawnSync(ffmpeg, ['-v', 'error', '-i', mp4Path, '-f', 'null', '-'], {
        encoding: 'utf8',
      })
      const poster = spawnSync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          '1.5',
          '-i',
          mp4Path,
          '-frames:v',
          '1',
          posterPath,
        ],
        { encoding: 'utf8' },
      )
      videoInfo = {
        file: `${MP4_NAME}`,
        path: relativeToRepo(mp4Path),
        bytes: statSync(mp4Path).size,
        sha256: sha256File(mp4Path),
        durationSec: parseDurationSeconds(mp4Path, ffmpeg),
        trimStartSec: Number(trimStartSec.toFixed(2)),
        endSec: Number(outputEndSec.toFixed(2)),
        outputDurationSec: Number(outputDurationSec.toFixed(2)),
        rawDurationSec,
        tailTrimSec:
          rawDurationSec === null ? null : Number((rawDurationSec - outputEndSec).toFixed(2)),
        decodeCheckExit: decode.status,
        decodeCheckStderr: (decode.stderr ?? '').slice(0, 500),
        poster: existsSync(posterPath)
          ? {
              file: POSTER_NAME,
              path: relativeToRepo(posterPath),
              bytes: statSync(posterPath).size,
              sha256: sha256File(posterPath),
            }
          : null,
        posterExit: poster.status,
        encoder: 'libx264',
        pixelFormat: 'yuv420p',
        faststart: true,
      }
    }
  }

  const manifest = {
    schema: 'round16-policy-center-capture-v1',
    capturedAt: new Date().toISOString(),
    gitHead: gitHead(),
    branch: spawnSync('git', ['branch', '--show-current'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).stdout.trim(),
    url: '/system/policy-center',
    viewport: VIEWPORT,
    account:
      'E2E seeded root/admin test account (credentials in apps/e2e/.auth/, not recorded here)',
    writeBoundary:
      'read-only + cancel; simulate is a read-only endpoint; no policy write was confirmed',
    timing: {
      recordStart,
      enteredAt,
      finishedAt,
      wallSeconds: Number(((finishedAt - recordStart) / 1000).toFixed(2)),
      trimStartSec: Number(trimStartSec.toFixed(2)),
      outputEndSec: Number(outputEndSec.toFixed(2)),
      outputDurationSec: outputDurationSec === null ? null : Number(outputDurationSec.toFixed(2)),
    },
    facts,
    screenshots: shots,
    video: videoInfo,
    rawVideo: rawMeta,
    ffmpegWarning,
  }
  writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`)

  const videoSummary = videoInfo
    ? `MP4 ${videoInfo.file} ${videoInfo.durationSec}s / ${videoInfo.bytes}B`
    : `未生成 MP4（${ffmpegWarning ?? '未知原因'}）`
  console.log(
    `[round16] V-01 完成：${shots.length} 张截图；${videoSummary}；manifest=${relativeToRepo(MANIFEST_FILE)}`,
  )
})
