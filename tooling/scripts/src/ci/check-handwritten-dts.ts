/**
 * 手写 `.d.ts` 的类型检查：**关掉 `skipLibCheck`，只报我们自己的文件**。
 *
 * ## 为什么需要这条门禁（实测）
 *
 * `skipLibCheck: true` 跳过的是**全部** `.d.ts` —— 不只是 `node_modules`，**也包括我们自己写的那十几份**。
 * 于是手写 `.d.ts` 里任何解析不了的写法都**静默退化成 `any`**，错误只在**消费方**漏出来，而且长得
 * 完全不像根因。
 *
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 被检查的工程（相对仓库根） */
export const DTS_PROJECT = 'apps/admin/tsconfig.dts.json'

/** 门禁只认这三种来源的诊断（与 `ts.Diagnostic` 解耦，好写用例） */
export interface DtsDiagLike {
  file: string | undefined
  /** 1-based；拿不到位置时为 0 */
  line: number
  message: string
}

export interface DtsFinding {
  file: string
  line: number
  message: string
}

/**
 * 这条诊断是不是「我们自己的**声明文件**」上的。**纯函数**（`root` 可注入，用例好写）。
 *
 * 判据三条：
 *   ① 以 `.d.ts` 结尾 —— 门禁只管手写声明文件。`.d.ts` 里的 `import` 会把普通 `.ts` 一起拉进
 */
export function isOwnFile(
  fileName: string | undefined,
  root: string = REPO_ROOT,
  relative: (from: string, to: string) => string = path.relative,
): boolean {
  if (fileName === undefined) return false
  if (!fileName.endsWith('.d.ts')) return false
  const rel = relative(root, fileName).replace(/\\/g, '/')
  if (rel.startsWith('..')) return false
  return !rel.split('/').includes('node_modules')
}

/** 只留我们自己的文件上的诊断。**纯函数**（`root` 可注入），用例直接喂它。 */
export function ownFindings(diags: readonly DtsDiagLike[], root: string = REPO_ROOT): DtsFinding[] {
  return diags
    .filter((d) => isOwnFile(d.file, root))
    .map((d) => ({ file: d.file as string, line: d.line, message: d.message }))
}

/** `ts.Diagnostic` → 解耦后的形状（带 1-based 行号） */
export function toDiagLike(d: ts.Diagnostic): DtsDiagLike {
  const message = ts.flattenDiagnosticMessageText(d.messageText, ' ')
  if (d.file === undefined || d.start === undefined)
    return { file: d.file?.fileName, line: 0, message }
  const { line } = d.file.getLineAndCharacterOfPosition(d.start)
  return { file: d.file.fileName, line: line + 1, message }
}

export function main(): void {
  const configPath = path.join(REPO_ROOT, DTS_PROJECT)
  if (!fs.existsSync(configPath))
    throw new PreconditionError(`找不到 ${DTS_PROJECT} —— 拒绝把「读不到东西」当绿灯`)

  const read = ts.readConfigFile(configPath, (f) => fs.readFileSync(f, 'utf8'))
  if (read.error !== undefined)
    throw new PreconditionError(
      `${DTS_PROJECT} 读不出来：${ts.flattenDiagnosticMessageText(read.error.messageText, ' ')}`,
    )

  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath))
  if (parsed.fileNames.length === 0)
    throw new PreconditionError(`${DTS_PROJECT} 一个文件都没包含进来 —— 拒绝把「扫不到东西」当绿灯`)

  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const findings = ownFindings(ts.getPreEmitDiagnostics(program).map(toDiagLike))

  out(
    `手写 .d.ts 检查：${parsed.fileNames.length} 个文件（skipLibCheck 关掉；依赖 .d.ts 的诊断不计）`,
  )

  if (findings.length === 0) {
    line('ok', '我们自己的 .d.ts 零错误 —— 没有被 skipLibCheck 藏起来的静默 any')
    return
  }

  for (const f of findings)
    lineErr(
      'violation',
      `${path.relative(REPO_ROOT, f.file).replace(/\\/g, '/')}:${f.line}\n    ${f.message}`,
    )
  err(`\n共 ${findings.length} 处。这些错误平时被 skipLibCheck 藏住，症状会跑到**消费方**去。`)
  throw new ViolationError(`手写 .d.ts 有 ${findings.length} 处类型错误（明细见上）`)
}
