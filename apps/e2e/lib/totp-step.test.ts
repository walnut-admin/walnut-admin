/**
 * `lib/totp-step.ts`：跨 30s 时间步的「新鲜验证码」分配。
 *
 * 判据：同 step 第二次调用要等到下一窗口；不同 secret 互不拖累；账本落盘供串行 worker
 * 进程先后共享且只存 hash；同进程并发调用依次拿不同 step。全部用假时钟，不真等 30s。
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateSync } from 'otplib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  forgetTotpStepMemoryForTests,
  freshTotpCode,
  resetTotpStepTrackerForTests,
  TOTP_STEP_MARGIN_MS,
  TOTP_STEP_MS,
} from './totp-step.ts'

/** otplib v13 要求 secret 至少 16 字节（128 bit）⇒ base32 至少 26 字符；这里用 32 字符（20 字节） */
const SECRET_A = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const SECRET_B = 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU'
/** 定在 step 开始后 1s：同一个 step 内还有 29s，边界与等待量都好算 */
const START_MS = 56_666_667 * TOTP_STEP_MS + 1_000
const START_STEP = Math.floor(START_MS / TOTP_STEP_MS)

function codeForStep(secret: string, step: number): string {
  return generateSync({ secret, epoch: step * (TOTP_STEP_MS / 1000) })
}

interface ManualClock {
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** 每次 sleep 的毫秒数（按调用顺序） */
  waits: number[]
  advance: (ms: number) => void
}

/** `sleep` 会真的把假时钟往前拨；这样 wait 循环不会空转 */
function manualClock(startMs: number): ManualClock {
  let current = startMs
  const waits: number[] = []
  return {
    now: () => current,
    sleep: async (ms: number) => {
      waits.push(ms)
      current += ms
    },
    waits,
    advance: (ms: number) => {
      current += ms
    },
  }
}

let tempDir = ''
let stateFile = ''

beforeEach(() => {
  // 进程内账本键是 sha256(secret)：跨用例复用同一 secret，必须先把内存账本清干净
  forgetTotpStepMemoryForTests()
  tempDir = mkdtempSync(path.join(tmpdir(), 'walnut-e2e-totp-step-'))
  stateFile = path.join(tempDir, 'totp-step-tracker.json')
})

afterEach(() => {
  forgetTotpStepMemoryForTests()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('freshTotpCode', () => {
  it('同一时间步的第二次调用等到下一窗口（边界 + 余量）才出码', async () => {
    const clock = manualClock(START_MS)

    const first = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits, '首次使用（空账本）应立刻出当前步的码，不等待').toEqual([])
    expect(first).toBe(codeForStep(SECRET_A, START_STEP))

    // 5s 后还在同一个 step：上次的码已被服务端认领过，必须等下一窗口
    clock.advance(5_000)
    const second = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits).toHaveLength(1)
    expect(clock.waits[0]).toBe(
      (START_STEP + 1) * TOTP_STEP_MS + TOTP_STEP_MARGIN_MS - (START_MS + 5_000),
    )
    expect(second).toBe(codeForStep(SECRET_A, START_STEP + 1))
    expect(second, '相邻时间步的两枚码不应相同').not.toBe(first)

    // 时间自然走到再下一个 step（超过上次记账的 step）时不再等待
    clock.advance(TOTP_STEP_MS)
    const third = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits, '当前 step 已大于上次使用 step 时不应等待').toHaveLength(1)
    expect(third).toBe(codeForStep(SECRET_A, START_STEP + 2))
  })

  it('不同 secret 各记各的账：A 用掉当前步不影响 B 在同一窗口出码', async () => {
    const clock = manualClock(START_MS)

    const aFirst = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    const bFirst = await freshTotpCode(SECRET_B, { ...clock, stateFile })
    expect(clock.waits, 'B 是第一次使用，不该被 A 的记账拖去等窗口').toEqual([])
    expect(aFirst).toBe(codeForStep(SECRET_A, START_STEP))
    expect(bFirst).toBe(codeForStep(SECRET_B, START_STEP))
    expect(bFirst).not.toBe(aFirst)

    // A 再用 → 等下一窗口；B 此时也跟着到了下一 step（自然 > 上次），不用再等
    const aSecond = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits).toHaveLength(1)
    expect(aSecond).toBe(codeForStep(SECRET_A, START_STEP + 1))
    const bSecond = await freshTotpCode(SECRET_B, { ...clock, stateFile })
    expect(clock.waits, 'B 的上次使用仍是旧 step，不该被 A 的第二次等待影响').toHaveLength(1)
    expect(bSecond).toBe(codeForStep(SECRET_B, START_STEP + 1))
  })

  it('账本落盘供串行 worker 进程共享：清掉内存后仍能认出上一进程用过的 step', async () => {
    const clock = manualClock(START_MS)
    const first = await freshTotpCode(SECRET_A, { ...clock, stateFile })

    // 模拟另一个 worker 进程：模块级内存账本为空，状态文件还在
    forgetTotpStepMemoryForTests()
    const second = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits, '新进程只靠磁盘账本也应识别当前 step 已被用过').toHaveLength(1)
    expect(second).toBe(codeForStep(SECRET_A, START_STEP + 1))
    expect(second).not.toBe(first)

    // 账本只存 sha256(secret)，不落 secret 明文（.e2e gitignored，但仍不写明文）
    const raw = readFileSync(stateFile, 'utf8')
    expect(raw).not.toContain(SECRET_A)
    expect(raw).toContain(createHash('sha256').update(SECRET_A).digest('hex'))
  })

  it('同一 secret 的并发调用串行化：依次拿到不同时间步的码', async () => {
    const clock = manualClock(START_MS)

    const [first, second] = await Promise.all([
      freshTotpCode(SECRET_A, { ...clock, stateFile }),
      freshTotpCode(SECRET_A, { ...clock, stateFile }),
    ])
    expect(clock.waits).toHaveLength(1)
    expect([first, second].sort()).toEqual(
      [codeForStep(SECRET_A, START_STEP), codeForStep(SECRET_A, START_STEP + 1)].sort(),
    )
  })

  it('resetTotpStepTrackerForTests 清掉内存与状态文件后回到空账本', async () => {
    const clock = manualClock(START_MS)
    await freshTotpCode(SECRET_A, { ...clock, stateFile })
    resetTotpStepTrackerForTests(stateFile)

    const again = await freshTotpCode(SECRET_A, { ...clock, stateFile })
    expect(clock.waits, '重置后应重新从当前 step 出码').toEqual([])
    expect(again).toBe(codeForStep(SECRET_A, START_STEP))
  })

  it('状态文件损坏时按空账本继续、不抛错（仅影响去重精度）', async () => {
    writeFileSync(stateFile, '{not json', 'utf8')
    const clock = manualClock(START_MS)

    // 损坏账本只会走 console.warn（测试里静音，避免污染读数）
    const warn = console.warn
    console.warn = () => {}
    try {
      const code = await freshTotpCode(SECRET_A, { ...clock, stateFile })
      expect(code).toBe(codeForStep(SECRET_A, START_STEP))
    } finally {
      console.warn = warn
    }
  })
})
