/**
 * mobile AVD E2E 的最小 TOTP 生成器（node:crypto HMAC-SHA1，30s / 6 位）。
 *
 * 为什么不用 `apps/e2e/lib/totp-step.ts`：那是 Playwright 侧 helper（依赖 otplib / env.ts），
 * 跨 app 相对 import 会打破包边界。这里与 e2e 共享「已用时间步账本」（`{ version: 1, steps }`，
 * 默认 `apps/e2e/.e2e/totp-step-tracker.json`）：服务端 `claimTotpTimeStep` 让同一 userId + factor
 * 的 30s 时间步只能成功用一次，两个 runner 进程靠同一份账本避免撞 40000。
 * 只支持串行 run（非并发安全）；账本只存 `sha256(secret) → step`，不落明文。
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import process from 'node:process'

/** 与后端 otplib 默认参数一致：30s 步长 / SHA1 / 6 位。 */
export const TOTP_STEP_MS = 30_000
/** 跨过边界后的余量（与 e2e 的 `TOTP_STEP_MARGIN_MS` 相同）：防 `setTimeout` 早醒 / 请求往返。 */
export const TOTP_STEP_MARGIN_MS = 750
const MAX_WAIT_ATTEMPTS = 8
const STALE_STEP_AGE = 240
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

interface TrackerStateFile {
  version: 1
  steps: Record<string, number>
}

function decodeBase32(secret: string): Buffer {
  const normalized = secret.replace(/[\s=]/g, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index < 0) throw new Error(`[mobile-e2e/totp] TOTP secret 含非法 base32 字符：${char}`)
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
      value &= (1 << bits) - 1
    }
  }
  return Buffer.from(bytes)
}

/** 生成 `epochMs` 所在 30s 时间步的 6 位 TOTP（RFC 6238，HMAC-SHA1）。 */
export function generateTotp(secret: string, epochMs: number): string {
  if (secret === '') throw new Error('[mobile-e2e/totp] TOTP secret 不能为空')
  const counter = Math.floor(epochMs / TOTP_STEP_MS)
  const message = Buffer.alloc(8)
  message.writeUInt32BE(Math.floor(counter / 0x1_0000_0000), 0)
  message.writeUInt32BE(counter >>> 0, 4)
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest()
  const offset = digest[digest.length - 1]! & 0x0f
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

function readTracker(stateFile: string): Record<string, number> {
  let raw: string
  try {
    raw = readFileSync(stateFile, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[mobile-e2e/totp] 读时间步账本失败（按空账本继续）：${stateFile}`)
    }
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as Partial<TrackerStateFile>
    const steps: unknown = parsed.steps
    if (typeof steps !== 'object' || steps === null || Array.isArray(steps)) return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(steps)) {
      if (typeof value === 'number' && Number.isSafeInteger(value)) out[key] = value
    }
    return out
  } catch {
    console.warn(`[mobile-e2e/totp] 时间步账本不是合法 JSON（按空账本继续）：${stateFile}`)
    return {}
  }
}

function persistTracker(stateFile: string, steps: Record<string, number>, nowMs: number): void {
  const cutoff = Math.floor(nowMs / TOTP_STEP_MS) - STALE_STEP_AGE
  for (const [key, value] of Object.entries(steps)) {
    if (value < cutoff) delete steps[key]
  }
  try {
    mkdirSync(dirname(stateFile), { recursive: true })
    const tmpFile = `${stateFile}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(
      tmpFile,
      `${JSON.stringify({ version: 1, steps } satisfies TrackerStateFile, null, 2)}\n`,
      'utf8',
    )
    renameSync(tmpFile, stateFile)
  } catch {
    console.warn(`[mobile-e2e/totp] 写时间步账本失败（仅影响后续 run 的去重）：${stateFile}`)
  }
}

export interface FreshTotpOptions {
  /** 与 e2e 共享的时间步账本文件（默认 `apps/e2e/.e2e/totp-step-tracker.json`）。 */
  stateFile: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * 取一枚「属于新时间步」的 6 位码：上次用过的 step ≥ 当前 step 时等到下一窗口再生成；
 * 生成后立刻记账（认领单调，请求失败也算烧掉该步）。账本只存 `sha256(secret) → step`，不落明文。
 */
export async function freshTotpCode(secret: string, options: FreshTotpOptions): Promise<string> {
  if (secret === '') throw new Error('[mobile-e2e/totp] freshTotpCode 需要非空 secret')
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const secretHash = createHash('sha256').update(secret).digest('hex')
  const steps = readTracker(options.stateFile)
  const last = steps[secretHash]
  let step = Math.floor(now() / TOTP_STEP_MS)
  if (last !== undefined) {
    for (let attempt = 0; step <= last; attempt += 1) {
      if (attempt >= MAX_WAIT_ATTEMPTS) {
        throw new Error(
          `[mobile-e2e/totp] 等待新时间步失败：已等 ${MAX_WAIT_ATTEMPTS} 次仍停在 step=${step}（上次 ${last}；时钟没有前进？）`,
        )
      }
      const nextStepAt = (last + 1) * TOTP_STEP_MS + TOTP_STEP_MARGIN_MS
      await sleep(Math.max(1, nextStepAt - now()))
      step = Math.floor(now() / TOTP_STEP_MS)
    }
  }
  const code = generateTotp(secret, step * TOTP_STEP_MS)
  steps[secretHash] = Math.max(steps[secretHash] ?? step, step)
  persistTracker(options.stateFile, steps, now())
  return code
}

/** 仅单测/自检用：删除账本文件。 */
export function resetTotpTrackerForTests(stateFile: string): void {
  try {
    unlinkSync(stateFile)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
