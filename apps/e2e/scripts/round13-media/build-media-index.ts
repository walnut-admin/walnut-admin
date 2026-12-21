import type { MediaItem } from './media-items.ts'
import { spawnSync } from 'node:child_process'
/**
 * 由策展清单 `media-items.ts` 生成影像索引：校验文件存在、算 sha256 / 字节数、汇总覆盖矩阵。
 * 运行：`node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/build-media-index.ts`
 * 产物：`apps/docs/src/public/media/round13/index.json` + 本轮 `media/artifacts/index.json`。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ITEMS, NOT_CAPTURED } from './media-items.ts'

const REPO = process.cwd()
const PUBLIC = path.join(REPO, 'apps/docs/src/public/media/round13')
const ARTIFACTS = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/artifacts')
const MATRIX = path.join(ARTIFACTS, 'error-matrix.json')

interface MatrixRow {
  code: number
  evidence: string
  surfaces: Record<string, { ui: string }>
}
interface MatrixFile {
  rows: MatrixRow[]
}

// `.git/HEAD` 是 `ref: refs/heads/...` 不是提交号 —— 用 git 解析 HEAD（失败再回退读文件）。
const commitResult = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: REPO,
  encoding: 'utf8',
  windowsHide: true,
})
const commit =
  commitResult.status === 0 && commitResult.stdout.trim() !== ''
    ? commitResult.stdout.trim()
    : readFileSync(path.join(REPO, '.git/HEAD'), 'utf8').trim()
const matrix = JSON.parse(readFileSync(MATRIX, 'utf8')) as MatrixFile

interface IndexedItem extends MediaItem {
  /** 派生字段：`video` = 短视频；`capture` = network/console/text 证据文件；其余为静态截图（`evidenceType` 保持原值） */
  type: 'image' | 'video' | 'capture'
  files: string[]
  sha256: string[]
  bytes: number[]
}

const problems: string[] = []
const items: IndexedItem[] = ITEMS.map((item) => {
  const sha256: string[] = []
  const bytes: number[] = []
  const files: string[] = []
  for (const file of item.files) {
    const abs = path.join(PUBLIC, file)
    if (!existsSync(abs)) {
      problems.push(`missing media: ${file} (item ${item.id})`)
      continue
    }
    const buffer = readFileSync(abs)
    sha256.push(createHash('sha256').update(buffer).digest('hex'))
    bytes.push(statSync(abs).size)
    files.push(file)
  }
  return {
    ...item,
    type:
      item.evidenceType === 'video'
        ? 'video'
        : ['network', 'console', 'text'].includes(item.evidenceType)
          ? 'capture'
          : 'image',
    files,
    sha256,
    bytes,
  }
})

const captured = items.filter((item) => item.status === 'captured')
const capturedCodes = new Set<number>(
  captured.filter((item) => typeof item.code === 'number').map((item) => item.code as number),
)
const uiRequired = matrix.rows.filter(
  (row) =>
    row.code !== 20000 &&
    row.evidence === 'production' &&
    Object.values(row.surfaces).some((surface) =>
      ['toast', 'inline', 'modal', 'page'].includes(surface.ui),
    ),
)
const missingUiRequired = uiRequired
  .map((row) => row.code)
  .filter((code) => !capturedCodes.has(code))

const coverage = {
  codesTotal: matrix.rows.length,
  errorCodes: matrix.rows.length - 1,
  uiRequiredCodes: uiRequired.map((row) => row.code),
  capturedCodes: [...capturedCodes].sort((a, b) => a - b),
  uiRequiredNotCaptured: missingUiRequired,
  bySurface: Object.fromEntries(
    ['web-desktop', 'miniapp', 'mobile'].map((surface) => [
      surface,
      {
        items: items.filter((item) => item.surface === surface && item.status === 'captured')
          .length,
        codes: [
          ...new Set(
            items
              .filter(
                (item) =>
                  item.surface === surface &&
                  item.status === 'captured' &&
                  typeof item.code === 'number',
              )
              .map((item) => item.code as number),
          ),
        ].sort((a, b) => a - b),
      },
    ]),
  ),
  pending: items.filter((item) => item.status === 'pending').map((item) => item.id),
  notCaptured: items.filter((item) => item.status === 'not-captured'),
  notCapturedGroups: NOT_CAPTURED,
  sources: Object.fromEntries(
    (['real', 'injected-response', 'page-render', 'real-tampered'] as const).map((source) => [
      source,
      items.filter((item) => item.status === 'captured' && item.source === source).length,
    ]),
  ),
  drillOnlyNotFaked: [40666, 40100, 40110, 40402, 40600, 40800, 50003, 50303, 50400, 50500],
}

const index = {
  schema: 'round13-evidence-v1',
  generatedAt: new Date().toISOString(),
  commit,
  branch: 'feat/round12-v3-full-flow',
  environment: 'e2e/default stage stack (3001/4173) · WeChat DevTools · Android AVD',
  policy: {
    base: 'apps/docs/src/zh-CN/content/errors/matrix.md',
    source: '@walnut/error-presentation resolver + 真实运行端',
    redaction:
      '无 token / 密码 / 验证码 / 真实邮箱手机 / 完整 deviceId / 密钥 / 内网 IP；mobile 登录页测试占位号码已遮盖；capture-log 只记 envelope code/msg 与界面文案',
    naming: 'apps/docs/src/public/media/round13/<surface>/<flows|errors>/<code-or-flow>/<step>.png',
    sourceRuns: {
      'round13-media-web':
        'apps/e2e/tests/media/round13-media.spec.ts（default profile，真实 3001/4173）',
      'round13-media-miniapp':
        'apps/e2e/scripts/round13-media/capture-miniapp.ts（WeChat DevTools automator 9421）',
      'round13-media-mobile':
        'apps/e2e/scripts/round13-media/capture-mobile.ts（AVD emulator-5554 + WebView CDP）',
      'round13-media-expansion-web':
        'apps/e2e/tests/media/round13-media-expansion.spec.ts（default profile；真实请求注入 canonical 错误壳 + 真 MFA 守卫）',
      'round13-media-expansion-miniapp':
        'apps/e2e/scripts/round13-media/capture-miniapp-expansion.ts（WeChat DevTools automator 9421；真 LockGuard / MFA 守卫 / sensitive 40119）',
      'round13-media-expansion-mobile':
        'apps/e2e/scripts/round13-media/capture-mobile-expansion.ts（AVD emulator-5554 + WebView CDP；真 LockGuard / MFA 守卫）',
      'round13-media-final-web':
        'apps/e2e/tests/media/round13-media-final.spec.ts（default profile；真实 Policy Center 开启 QR / deviceLogin；canonical 注入 + 40605 自愈失败 + 会话终态 banner）',
      'round13-media-recapture-web':
        'apps/e2e/tests/media/round13-media-expansion.spec.ts 重跑（P3 seed 生效后；32 toast 表头 = 角色数量；F6 启动抖动自动 reload）',
      'round13-media-recapture-miniapp':
        'apps/e2e/scripts/round13-media/capture-miniapp-expansion.ts 重采（P3 `mangle:false` 重建 dist + DevTools compile cache clean）',
      'round13-media-recapture-mobile':
        'apps/e2e/scripts/round13-media/capture-mobile-expansion.ts 重采（已含 P3 的 3002 APK）',
      'round13-media-auth-web':
        'apps/e2e/tests/media/round13-media-auth.spec.ts（真实 WebAuthn 虚拟认证器 / QR 跨端成功 / 邮箱 OTP + 忘记密码重置）',
      'round13-media-auth2-web':
        'apps/e2e/tests/media/round13-media-auth.spec.ts 重跑（后续⑦：独立匿名忘记密码完整重置 7 张 + 邮箱 OTP 登录回归；不再依赖 OTP 登录后登出；57c853cb admin 构建）',
      'round13-media-final2-web':
        'apps/e2e/tests/media/round13-media-final.spec.ts 会话终态用例重跑（后续⑦：去掉 WebSocket stub/阻断，真实 socket.io 连接收到 FORCE_QUIT 仍保留 code-specific banner；57c853cb admin 构建）',
      'round14-v3-web':
        'apps/e2e/tests/media/round14-media-v3.spec.ts + apps/e2e/scripts/round14-v3/probe-v3-errors.ts（default profile，真实 3001/4173；v3-only 真端登录/MFA 重采、40125–40128/40112/40113/40099/40101/40120/40111/42900 真实触发）',
      'round12-v3-full':
        'verification-artifacts/2026-12-21-round12/e2e/final（Web/off、Desktop、Miniapp、Mobile）',
    },
  },
  items,
  coverage,
}

const text = `${JSON.stringify(index, null, 2)}\n`
writeFileSync(path.join(PUBLIC, 'index.json'), text)
mkdirSync(ARTIFACTS, { recursive: true })
writeFileSync(path.join(ARTIFACTS, 'index.json'), text)

// 输出还要过仓库格式门禁（oxfmt）：JSON 由 JS 序列化，缩进 / 键序与 oxfmt 不一致，写完统一格式化。
const oxfmt = path.join(
  REPO,
  'node_modules/.bin',
  process.platform === 'win32' ? 'oxfmt.cmd' : 'oxfmt',
)
const formatted = spawnSync(
  oxfmt,
  ['--write', path.join(PUBLIC, 'index.json'), path.join(ARTIFACTS, 'index.json')],
  { cwd: REPO, encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32' },
)
if (formatted.status !== 0) {
  console.warn('[round13-media] oxfmt 未成功，请手动格式化 index.json：', formatted.stderr)
}

const summary = {
  items: items.length,
  captured: captured.length,
  capturedCodes: coverage.capturedCodes.length,
  uiRequired: uiRequired.length,
  uiRequiredNotCaptured: missingUiRequired.length,
  problems,
}
console.log(JSON.stringify(summary, null, 2))
if (problems.length > 0) process.exitCode = 1
