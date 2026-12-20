/**
 * `test:weapp` 的 skip / fail 语义唯一判据。
 *
 * 默认（不设 `MINIAPP_E2E_REQUIRE`）：缺 DevTools / dist 等前置仍跳过，但明确打印
 * `SKIPPED ≠ PASS`；`MINIAPP_E2E_REQUIRE=1`：任何 skip 原因都变成失败（证据 / 发版 run 用）。
 * 未执行 ≠ 通过：strict 下缺环境或未开启真实链路都直接非零退出，不靠 skip 洗绿。
 */
import process from 'node:process'

export type E2eGateMode = 'run' | 'skip' | 'fail'

export interface E2eGateInput {
  /** 套件标签（日志前缀）。 */
  label: string
  /** 跳过原因；null 表示前置齐全。 */
  skipReason: string | null
  /** strict 失败时的补齐提示（缺哪条命令 / 哪个 env）。 */
  strictHint?: string
  /** 缺省从 `process.env.MINIAPP_E2E_REQUIRE === '1'` 读取；单测可显式传。 */
  requireMode?: boolean
}

export interface E2eGateDecision {
  mode: E2eGateMode
  message: string | null
}

/** 纯函数：按 skipReason × strict 决定 run / skip / fail 及文案（便于单测，不读进程状态之外的东西）。 */
export function resolveE2eGate(input: E2eGateInput): E2eGateDecision {
  const requireMode = input.requireMode ?? process.env.MINIAPP_E2E_REQUIRE === '1'
  if (input.skipReason === null) return { mode: 'run', message: null }
  if (requireMode) {
    const hint = input.strictHint === undefined ? '' : `\n  ${input.strictHint}`
    return {
      mode: 'fail',
      message:
        `[${input.label}] MINIAPP_E2E_REQUIRE=1：前置不满足，拒绝 skip（未执行 ≠ 通过）：` +
        `${input.skipReason}${hint}`,
    }
  }
  return {
    mode: 'skip',
    message:
      `[${input.label}] SKIPPED ≠ PASS：${input.skipReason}\n` +
      '  本地宽松模式跳过；证据 / 发版 run 请带 MINIAPP_E2E_REQUIRE=1（缺环境将失败）。',
  }
}

/**
 * 在 spec 模块顶层调用：run → 正常 describe；skip → 打印 `SKIPPED ≠ PASS` 并 describe.skip；
 * fail → 直接抛错（该 spec 文件收集阶段失败，vitest 非零退出）。
 */
export function applyE2eGate(input: E2eGateInput): 'run' | 'skip' {
  const decision = resolveE2eGate(input)
  if (decision.mode === 'fail') {
    throw new Error(decision.message ?? `[${input.label}] MINIAPP_E2E_REQUIRE=1 blocked`)
  }
  if (decision.mode === 'skip') {
    console.warn(`\n${decision.message}\n`)
  }
  return decision.mode
}
