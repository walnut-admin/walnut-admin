/**
 * TOTP 时间步防重放下的「新鲜验证码」分配器。
 *
 * 服务端 `claimTotpTimeStep` 让同一 userId + factor 的 30s 时间步只能成功用一次；E2E 的
 * `rootClient()` 每用例新建设备、UI 登录又共用 admin secret，同一窗口反复 `generateSync`
 * 必然撞 40000。这里按 secret 记最后使用时步（落盘，串行 worker 进程先后共享账本），
 * 当前步已用过就等到下一窗口（边界 + 余量）再出码；服务端防重放不做任何削弱。
 * 并发边界：只支持当前 E2E 的 workers=1 串行模型；非并发安全，勿用于 workers>1 / 并行 run。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { generateSync } from 'otplib'
import { ARTIFACT_DIR } from '../scripts/env.ts'

/** 与后端 otplib 默认参数一致：30s / sha1 / 6 位 */
export const TOTP_STEP_MS = 30_000
/**
 * 跨过边界后的余量：`setTimeout` 可能早醒 1–2ms，请求往返也要一点时间。
 * 750ms 落在约定的 500–1500ms 区间：新码在步内还剩 29s+ 的可用时间。
 */
export const TOTP_STEP_MARGIN_MS = 750
/** 同一时间步最多等几次（正常 1 次；早醒只补等剩下的零星毫秒） */
const MAX_WAIT_ATTEMPTS = 8
/** 多久以前的记录可以清掉（2 小时；只防账本无限膨胀，secret 每轮 stack-setup 都会重生成） */
const STALE_STEP_AGE = 240

/**
 * 供串行 worker 进程顺序共享的时间步账本（gitignored；命名 profile 各用各的目录）。
 *
 * 为什么落盘：workers=1 下 project 边界（stack-setup → auth-setup → smoke，或失败后）仍会
 * 重启 worker 进程，模块级 Map 跨不过去；auth-setup 的 UI 用掉 S 步后，smoke 第一个
 * rootClient() 在另一进程里，只靠内存会以为 S 还没用过、又生成同一个码。账本只存
 * `sha256(secret) → 时间步`（不落明文），`.e2e/` 已 gitignored。
 * 写入是「顺序读 → 原子 rename」但**不加文件锁**：只能串行使用，非并发安全（见文件头）。
 */
export const TOTP_STEP_TRACKER_FILE = path.join(ARTIFACT_DIR, 'totp-step-tracker.json')

/** 进程内账本：`sha256(secret)` → 已用过的最大时间步 */
const usedSteps = new Map<string, number>()
/** 进程内同 secret 的串行队列：保证并发调用依次拿到不同时间步 */
const pendingBySecret = new Map<string, Promise<unknown>>()

/** `freshTotpCode` 的可注入依赖（单测用假时钟；默认走真实 `Date.now` / `setTimeout`） */
export interface FreshTotpCodeOptions {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** `null` = 只用内存账本、不读写磁盘；缺省 = {@link TOTP_STEP_TRACKER_FILE} */
  stateFile?: string | null
}

interface TrackerStateFile {
  version: 1
  steps: Record<string, number>
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** 与 otplib 的 `floor(epochSeconds / period)` 同一口径（t0 默认 0） */
function timeStepAt(nowMs: number): number {
  return Math.floor(nowMs / TOTP_STEP_MS)
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function readStateFile(stateFile: string | null): Record<string, number> {
  if (stateFile === null) return {}
  let raw: string
  try {
    raw = readFileSync(stateFile, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      console.warn(
        `[e2e/totp-step] 读时间步账本失败（按空账本继续）：${stateFile}: ${String(error)}`,
      )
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
  } catch (error) {
    console.warn(
      `[e2e/totp-step] 时间步账本不是合法 JSON（按空账本继续）：${stateFile}: ${String(error)}`,
    )
    return {}
  }
}

function lastUsedStep(secretHash: string, stateFile: string | null): number | undefined {
  const memory = usedSteps.get(secretHash)
  const persisted = readStateFile(stateFile)[secretHash]
  if (memory === undefined) return persisted
  if (persisted === undefined) return memory
  return Math.max(memory, persisted)
}

function persistUsedStep(
  secretHash: string,
  step: number,
  stateFile: string | null,
  nowMs: number,
): void {
  if (stateFile === null) return
  const steps = readStateFile(stateFile)
  steps[secretHash] = Math.max(steps[secretHash] ?? step, step)
  // 只留最近两小时的记录：secret 每轮 stack-setup 都会重新生成，旧 key 没有意义
  const cutoff = timeStepAt(nowMs) - STALE_STEP_AGE
  for (const [key, value] of Object.entries(steps)) {
    if (value < cutoff) delete steps[key]
  }
  try {
    mkdirSync(path.dirname(stateFile), { recursive: true })
    const tmpFile = `${stateFile}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(
      tmpFile,
      `${JSON.stringify({ version: 1, steps } satisfies TrackerStateFile, null, 2)}\n`,
      'utf8',
    )
    // 原子替换：读方只会看到完整的旧文件或完整的新文件
    renameSync(tmpFile, stateFile)
  } catch (error) {
    console.warn(
      `[e2e/totp-step] 写时间步账本失败（仅影响后续 worker 的去重）：${stateFile}: ${String(error)}`,
    )
  }
}

function enqueueFreshCode<T>(secretHash: string, run: () => Promise<T>): Promise<T> {
  const previous = pendingBySecret.get(secretHash) ?? Promise.resolve()
  const task = previous.then(run)
  const tail = task.then(
    () => undefined,
    () => undefined,
  )
  pendingBySecret.set(secretHash, tail)
  void tail.then(() => {
    if (pendingBySecret.get(secretHash) === tail) pendingBySecret.delete(secretHash)
  })
  return task
}

/**
 * 取一枚属于新时间步的 TOTP 六位码：上次用过的 step ≥ 当前 step 时，等到下一窗口再生成；
 * 不同 secret 各自记账、互不影响。生成后立刻记账（认领单调，请求失败也算烧掉该步）。
 */
export async function freshTotpCode(
  secret: string,
  options: FreshTotpCodeOptions = {},
): Promise<string> {
  if (secret === '') {
    throw new Error('[e2e/totp-step] freshTotpCode 需要非空 secret')
  }
  const secretHash = hashSecret(secret)
  return enqueueFreshCode(secretHash, async () => {
    const now = options.now ?? Date.now
    const sleep = options.sleep ?? defaultSleep
    const stateFile = options.stateFile === undefined ? TOTP_STEP_TRACKER_FILE : options.stateFile
    const last = lastUsedStep(secretHash, stateFile)
    let step = timeStepAt(now())
    if (last !== undefined) {
      for (let attempt = 0; step <= last; attempt += 1) {
        if (attempt >= MAX_WAIT_ATTEMPTS) {
          throw new Error(
            `[e2e/totp-step] 等待新时间步失败：已等 ${MAX_WAIT_ATTEMPTS} 次仍停在 step=${step}（上次 ${last}；时钟没有前进？）`,
          )
        }
        const nextStepAt = (last + 1) * TOTP_STEP_MS + TOTP_STEP_MARGIN_MS
        await sleep(Math.max(1, nextStepAt - now()))
        step = timeStepAt(now())
      }
    }
    const code = generateSync({ secret, epoch: step * (TOTP_STEP_MS / 1000) })
    usedSteps.set(secretHash, Math.max(usedSteps.get(secretHash) ?? step, step))
    persistUsedStep(secretHash, step, stateFile, now())
    return code
  })
}

/** 清空进程内账本，并（默认）删掉状态文件 —— 仅单测使用；传 `null` 只清内存。 */
export function resetTotpStepTrackerForTests(
  stateFile: string | null = TOTP_STEP_TRACKER_FILE,
): void {
  usedSteps.clear()
  pendingBySecret.clear()
  if (stateFile === null) return
  try {
    unlinkSync(stateFile)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/**
 * 只清进程内账本、保留状态文件 —— 单测用来模拟「串行交替的另一个 worker 进程」：
 * 新进程没有内存账本，但能从磁盘读到上一步（不代表并发进程安全）。
 */
export function forgetTotpStepMemoryForTests(): void {
  usedSteps.clear()
  pendingBySecret.clear()
}
