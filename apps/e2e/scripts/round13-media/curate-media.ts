/**
 * 把 `verification-artifacts/.../media/raw/<surface>/` 的真实截图拷进文档站 public（按同名路径）。
 * 运行：`node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/curate-media.ts`
 * 之后跑 `build-media-index.ts` 校验文件 / sha256 / 覆盖矩阵；mobile 登录页的测试占位号码另行用
 * `verification-artifacts/.../media/tools/redact-web.py / redact-mobile.py` 遮盖（见 README）。
 * LINK: apps/docs/src/public/media/round13/README.md
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const REPO = process.cwd()
const RAW = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw')
const PUBLIC = path.join(REPO, 'apps/docs/src/public/media/round13')
const ARTIFACTS = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/artifacts')

const MAP: Record<string, string> = {
  web: 'web-desktop',
  miniapp: 'miniapp',
  mobile: 'mobile',
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry)
    if (statSync(abs).isDirectory()) out.push(...walk(abs))
    else out.push(abs)
  }
  return out
}

let copied = 0
for (const [rawSurface, targetSurface] of Object.entries(MAP)) {
  const rawDir = path.join(RAW, rawSurface)
  if (!existsSync(rawDir)) {
    console.log(`[curate] skip ${rawSurface}（raw 目录不存在）`)
    continue
  }
  for (const file of walk(rawDir)) {
    if (!file.endsWith('.png')) continue
    const name = path.basename(file)
    if (name.startsWith('FAILED-')) continue
    const relFromRaw = path.relative(rawDir, file).replaceAll('\\', '/')
    // miniapp/mobile 的截图在 `screenshots/` 下；web 直接是相对路径
    const rel = relFromRaw.replace(/^screenshots\//, '')
    const dest = path.join(PUBLIC, targetSurface, rel)
    mkdirSync(path.dirname(dest), { recursive: true })
    copyFileSync(file, dest)
    copied += 1
    console.log(`[curate] ${targetSurface}/${rel}`)
  }
  const log = path.join(rawDir, 'capture-log.json')
  if (existsSync(log)) {
    mkdirSync(ARTIFACTS, { recursive: true })
    copyFileSync(log, path.join(ARTIFACTS, `capture-log-${rawSurface}.json`))
  }
  const expansionLog = path.join(rawDir, 'capture-log-expansion.json')
  if (existsSync(expansionLog)) {
    mkdirSync(ARTIFACTS, { recursive: true })
    copyFileSync(expansionLog, path.join(ARTIFACTS, `capture-log-${rawSurface}-expansion.json`))
  }
  // 后续③：每个用例单独一份 capture-log（worker 失败重启不会互覆盖）
  for (const entry of readdirSync(rawDir)) {
    if (!/^capture-log-final-.+\.json$/.test(entry)) continue
    mkdirSync(ARTIFACTS, { recursive: true })
    const target = `capture-log-${rawSurface}-${entry.replace('capture-log-final-', 'final-')}`
    copyFileSync(path.join(rawDir, entry), path.join(ARTIFACTS, target))
  }
  // 后续⑤：认证流程（WebAuthn / QR 成功 / OTP + 忘记密码）每用例一份 capture-log-auth-*.json
  for (const entry of readdirSync(rawDir)) {
    if (!/^capture-log-auth-.+\.json$/.test(entry)) continue
    mkdirSync(ARTIFACTS, { recursive: true })
    const target = `capture-log-${rawSurface}-${entry.replace('capture-log-auth-', 'auth-')}`
    copyFileSync(path.join(rawDir, entry), path.join(ARTIFACTS, target))
  }
}
console.log(`[curate] copied ${copied} screenshots → ${PUBLIC}`)
