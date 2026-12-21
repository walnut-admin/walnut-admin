/**
 * 把 `round14-media-v3.spec.ts` 的 raw 截图 / capture-log 与 `probe-v3-errors.json` 策展进
 * 文档站 public（`web-desktop/{flows/login-v3,errors,captures}`）与 media artifacts。
 * 不做全量 raw → public 拷贝（避免覆盖已脱敏的 mobile 图）；只拷本批显式清单。
 * 运行：node apps/e2e/scripts/round14-v3/curate-v3-evidence.ts
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const REPO = process.cwd()
const RAW_WEB = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw/web')
const V3 = path.join(REPO, 'verification-artifacts/2026-12-22-round13/v3-e2e')
const ARTIFACTS = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/artifacts')
const PUBLIC = path.join(REPO, 'apps/docs/src/public/media/round13')

const FILES: Array<[string, string]> = [
  ['flows/login-v3/01-login-page.png', 'web-desktop/flows/login-v3/01-login-page.png'],
  ['flows/login-v3/02-mfa-verified.png', 'web-desktop/flows/login-v3/02-mfa-verified.png'],
  ['flows/login-v3/03-home-after-login.png', 'web-desktop/flows/login-v3/03-home-after-login.png'],
  [
    'flows/login-v3/04-healed-system-user.png',
    'web-desktop/flows/login-v3/04-healed-system-user.png',
  ],
  ['flows/login-v3/05-preauth-key-heal.png', 'web-desktop/flows/login-v3/05-preauth-key-heal.png'],
  [
    'flows/login-v3/06-40125-self-healed.png',
    'web-desktop/flows/login-v3/06-40125-self-healed.png',
  ],
  [
    'errors/40128-challenge-invalid-real.png',
    'web-desktop/errors/40128-challenge-invalid-real.png',
  ],
  [
    'errors/40099-response-signature-tampered.png',
    'web-desktop/errors/40099-response-signature-tampered.png',
  ],
  [
    'errors/40099-response-signature-missing.png',
    'web-desktop/errors/40099-response-signature-missing.png',
  ],
  [
    'errors/40127-key-state-revoked-real.png',
    'web-desktop/errors/40127-key-state-revoked-real.png',
  ],
  [
    'errors/40125-no-session-key-not-healed.png',
    'web-desktop/errors/40125-no-session-key-not-healed.png',
  ],
]

const LOGS: Array<[string, string]> = [
  ['capture-log-v3-login.json', 'v3-login-network.json'],
  ['capture-log-v3-heal.json', 'v3-heal-network.json'],
  ['capture-log-v3-failures.json', 'v3-failure-network.json'],
  ['capture-log-v3-preauth-heal.json', 'v3-preauth-heal-network.json'],
  ['capture-log-v3-40128.json', 'v3-40128-network.json'],
]

let copied = 0
let missing = 0
for (const [src, dest] of FILES) {
  const from = path.join(RAW_WEB, src)
  if (!existsSync(from)) {
    console.warn(`[curate-v3] MISSING ${src}`)
    missing += 1
    continue
  }
  const to = path.join(PUBLIC, dest)
  mkdirSync(path.dirname(to), { recursive: true })
  copyFileSync(from, to)
  copied += 1
  console.log(`[curate-v3] ${dest} (${statSync(to).size} B)`)
}

for (const [src, dest] of LOGS) {
  const from = path.join(RAW_WEB, src)
  if (!existsSync(from)) {
    console.warn(`[curate-v3] MISSING ${src}`)
    missing += 1
    continue
  }
  const to = path.join(PUBLIC, 'web-desktop/captures', dest)
  mkdirSync(path.dirname(to), { recursive: true })
  copyFileSync(from, to)
  mkdirSync(ARTIFACTS, { recursive: true })
  copyFileSync(from, path.join(ARTIFACTS, dest.replace('v3-', 'capture-log-web-v3-')))
  copied += 1
  console.log(`[curate-v3] captures/${dest} (${statSync(to).size} B)`)
}

const probe = path.join(V3, 'probe-v3-errors.json')
if (existsSync(probe)) {
  const to = path.join(PUBLIC, 'web-desktop/captures/v3-probe-errors.json')
  copyFileSync(probe, to)
  copyFileSync(probe, path.join(ARTIFACTS, 'probe-v3-errors.json'))
  copied += 1
  console.log(`[curate-v3] captures/v3-probe-errors.json (${statSync(to).size} B)`)
} else {
  console.warn('[curate-v3] MISSING probe-v3-errors.json')
  missing += 1
}

console.log(`[curate-v3] copied=${copied} missing=${missing}`)
if (missing > 0) process.exitCode = 1
