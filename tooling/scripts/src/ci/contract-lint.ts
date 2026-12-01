/**
 * `pnpm walnut contract:lint` —— 对 `apps/server/openapi.json` 跑 Spectral（C11 / D11）。
 *
 * ## 它补的是哪条缝
 *
 * openapi.json 是前端类型的真源（`@walnut/api-types` 的 schema.d.ts 从它生成），但此前**没有
 * 任何东西检查它本身是不是一份稳定的契约**：operationId 改名会让生成的 client 方法改名、
 * 200 响应丢掉 schema 会让前端类型退化成任何值、重复 operationId 会让生成器二选一 ——
 * 这些都不影响 server 编译与单测，也不会被 openapi 的「导出 → 生成 → git diff」发现
 * （那份门禁只保证生成物与当前导出锁步，不评价文档形态）。
 *
 * ## 规则集与 allowlist 的分工
 *
 * 规则集在 `tooling/scripts/contract/spectral.yaml`（为什么是 YAML 而不是 `.ts` 写在文件头）。
 * Spectral 6.17.1 **没有** baseline / allowlist 机制，所以「首跑 findings 走修复或显式 allowlist」
 * 在这一层做：读 spectral 的 JSON findings，逐条按 `<code>|<jsonpath>` 查 `contract/allowlist.json`。
 * 不在 allowlist 的 finding 一律判红；allowlist 里未被命中的键只提示（不判红）—— 删掉多余的键
 * 是清理动作，不该让一次合法的描述补全变成推送阻塞。
 *
 * ## 判据的三态
 *
 * 通过（0）／有未批准的 finding（1，`ViolationError`）／本机没装光谱（3，`SkippedError`）。
 * 第三个只在依赖没装上时出现（它是 `@walnut/scripts` 的 devDependency，正常 `pnpm install`
 * 之后必然在）；prepush 会把它打成一未验证行，CI 里那一步会因为退出码 3 直接红。
 *
 * ## 只读
 *
 * 本命令**从不写** openapi.json 或 schema.d.ts：Spectral 只读文件。C11 的验收口径之一就是
 * 「工具只读不写」，这一条由 `git diff --stat apps/server/openapi.json` 在提交前人工复核。
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { ChildRunError, runArgs } from '../lib/child-run.ts'
import { PreconditionError, SkippedError, ViolationError } from '../lib/errors.ts'
import { line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 被 lint 的文档（相对仓库根；与 openapi:check 的生成物同一个文件） */
export const OPENAPI_FILE = 'apps/server/openapi.json'
/** 规则集（相对仓库根；理由与规则清单见文件头） */
export const RULESET_FILE = 'tooling/scripts/contract/spectral.yaml'
/** 显式 allowlist（相对仓库根） */
export const ALLOWLIST_FILE = 'tooling/scripts/contract/allowlist.json'

/** Spectral JSON formatter 的一条结果（只声明本命令用到的字段） */
export interface SpectralFinding {
  /** 规则 id（ruleset 的键，或 `spectral:oas` 的内置规则名） */
  code: string
  /** 命中位置的 JSONPath 段数组 */
  path: Array<string | number>
  /** 人话说明（ruleset 的 message / 内置规则的诊断） */
  message: string
  /** 0 = error，1 = warn，2 = info，3 = hint（Spectral 的固定编码） */
  severity: number
}

/** allowlist 文件的形态（见 `contract/allowlist.json` 的 `$comment`） */
export interface ContractAllowlist {
  version: number
  /** 规则 code → 为什么这一类被放行（每条都必须解释清楚，不许敷衍） */
  reasons: Record<string, string>
  /** 精确键：`<规则 code>|<finding JSONPath 用 . 连接>` */
  allow: string[]
}

/** 一条 finding 的 allowlist 键（**唯一**的拼法：匹配与生成都走这里） */
export function findingKey(finding: Pick<SpectralFinding, 'code' | 'path'>): string {
  return `${finding.code}|${finding.path.join('.')}`
}

/**
 * 把 allowlist 读成集合，并做**形态校验**。
 *
 * 校验放在读取时而不是用例里：allowlist 是门禁的判据，它坏掉（键拼错、理由被删）时
 * 最坏的结果是「本该拦的 finding 被当成已批准」—— 必须在跑 Spectral 之前就 loudly 失败。
 * 一条理由至少 20 个字符：`allowlist.json` 的 `$comment` 已说明「不许敷衍」，这里给它牙。
 */
export function parseAllowlist(raw: unknown): ContractAllowlist {
  const doc = raw as Partial<ContractAllowlist> | null
  const problems: string[] = []
  if (doc === null || typeof doc !== 'object') problems.push('根节点必须是对象')
  if (doc?.version !== 1) problems.push('`version` 必须是 1')
  const reasons = doc?.reasons
  if (reasons === null || typeof reasons !== 'object' || Array.isArray(reasons))
    problems.push('`reasons` 必须是「规则 code → 理由」的对象')
  const allow = doc?.allow
  if (!Array.isArray(allow) || allow.some((key) => typeof key !== 'string'))
    problems.push('`allow` 必须是字符串数组')
  if (problems.length > 0)
    throw new PreconditionError(
      `${ALLOWLIST_FILE} 形态不合法：${problems.join('；')}。allowlist 是门禁判据，修好再跑。`,
    )

  const list = allow as string[]
  const reasonMap = reasons as Record<string, string>
  for (const [code, why] of Object.entries(reasonMap)) {
    if (typeof why !== 'string' || why.trim().length < 20)
      problems.push(`reasons.${code} 的理由太短（至少要写清「为什么这一类被放行」）`)
  }
  for (const key of list) {
    const code = key.split('|')[0]
    if (code === undefined || code === '' || !key.includes('|'))
      problems.push(`allow 里的键 \`${key}\` 不是 \`<code>|<jsonpath>\` 形态`)
    else if (reasonMap[code] === undefined)
      problems.push(`allow 里的键引用了一个没有理由的规则 \`${code}\``)
  }
  if (problems.length > 0)
    throw new PreconditionError(
      `${ALLOWLIST_FILE} 的条目不合法：${problems.join('；')}。每条放行都必须有理由。`,
    )
  return { version: 1, reasons: reasonMap, allow: list }
}

export interface PartitionedFindings {
  /** allowlist 里有的 finding（它们的 code 都有理由 —— 已由 parseAllowlist 保证） */
  allowed: SpectralFinding[]
  /** allowlist 里没有的 finding（必须判红） */
  unexpected: SpectralFinding[]
  /** allowlist 里有、本次却没有命中的键（只提示：多半是描述补全后该删的残留） */
  unusedKeys: string[]
}

/** 纯函数：找 findings 与 allowlist 的交差集（用例覆盖三面） */
export function partitionFindings(
  findings: readonly SpectralFinding[],
  allowlist: ContractAllowlist,
): PartitionedFindings {
  const allowedKeys = new Set(allowlist.allow)
  const seen = new Set<string>()
  const allowed: SpectralFinding[] = []
  const unexpected: SpectralFinding[] = []
  for (const finding of findings) {
    const key = findingKey(finding)
    if (allowedKeys.has(key)) {
      allowed.push(finding)
      seen.add(key)
    } else {
      unexpected.push(finding)
    }
  }
  return {
    allowed,
    unexpected,
    unusedKeys: allowlist.allow.filter((key) => !seen.has(key)),
  }
}

/**
 * 解析 Spectral 的 JSON 输出。
 *
 * `-q` 之后 stdout 应当只有 JSON；仍然容忍包住它的日志行（取第一个 `[` 到最后一个 `]`），
 * 因为 formatter / loader 的告警在不同版本里出现过写 stdout 的行为。解析不出来时
 * **把原文带进错误**：那是 ruleset 坏了的形态，读者需要看到 Spectral 自己的诊断。
 */
export function parseFindings(text: string): SpectralFinding[] {
  const trimmed = text.trim()
  const start = trimmed.indexOf('[')
  const end = trimmed.lastIndexOf(']')
  if (start === -1 || end <= start)
    throw new Error(`Spectral 没有输出 JSON findings（原文见下）：\n${trimmed || '(空输出)'}`)
  const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1))
  if (!Array.isArray(parsed)) throw new TypeError('Spectral 的 JSON 输出不是数组')
  return parsed.map((item, index) => {
    const finding = item as Partial<SpectralFinding>
    if (
      typeof finding.code !== 'string' ||
      !Array.isArray(finding.path) ||
      typeof finding.message !== 'string' ||
      typeof finding.severity !== 'number'
    )
      throw new TypeError(`Spectral findings[${index}] 的形态不认识：${JSON.stringify(item)}`)
    return {
      code: finding.code,
      path: finding.path as Array<string | number>,
      message: finding.message,
      severity: finding.severity,
    }
  })
}

/** 解析 `@stoplight/spectral-cli` 的可执行入口（ESM 解析，找不到就按「未安装」跳过） */
function resolveSpectralEntry(): string | null {
  try {
    return fileURLToPath(import.meta.resolve('@stoplight/spectral-cli'))
  } catch {
    return null
  }
}

const SEVERITY_LABEL = ['error', 'warn', 'info', 'hint'] as const

function formatFinding(finding: SpectralFinding): string {
  const severity = SEVERITY_LABEL[finding.severity] ?? `severity:${finding.severity}`
  return `  [${severity}] ${finding.code} @ ${finding.path.join('.')}\n    ${finding.message}`
}

export async function main(): Promise<void> {
  for (const rel of [OPENAPI_FILE, RULESET_FILE, ALLOWLIST_FILE]) {
    if (!existsSync(path.join(REPO_ROOT, rel)))
      throw new PreconditionError(
        `${rel} 不存在。openapi.json 由 \`pnpm walnut openapi:check:export\` 产出；规则集与 allowlist 随仓库提交。`,
      )
  }

  const allowlist = parseAllowlist(
    JSON.parse(readFileSync(path.join(REPO_ROOT, ALLOWLIST_FILE), 'utf8')),
  )
  const spectral = resolveSpectralEntry()
  if (spectral === null)
    throw new SkippedError(
      '没找到 @stoplight/spectral-cli（它是 @walnut/scripts 的 devDependency）：先跑 pnpm install。',
    )

  const chunks: string[] = []
  try {
    await runArgs(
      process.execPath,
      [spectral, 'lint', OPENAPI_FILE, '--ruleset', RULESET_FILE, '--format', 'json', '--quiet'],
      {
        cwd: REPO_ROOT,
        output: { write: (text) => chunks.push(text) },
        note: () => {},
        heartbeatMs: 0,
        budgetDefaultMs: 5 * 60_000,
        timeoutHint:
          '   Spectral 超过 5 分钟没有结束。先单独跑 `pnpm exec spectral lint apps/server/openapi.json --ruleset tooling/scripts/contract/spectral.yaml` 定位。',
      },
    )
  } catch (error) {
    if (error instanceof ChildRunError && (error.exitCode === 0 || error.exitCode === 1)) {
      // Spectral 在有 error 级 finding 时退 1 —— 这正是本命令要判断的输入，不是工具失败。
      // 0 / 1 之外的退出码（ruleset 装不起来、CLI 崩了）继续向上抛，由 runCli 归成脚本错误。
    } else {
      throw error
    }
  }

  const output = chunks.join('')
  // exitCode 0 时也可能有 warn/info（本规则集当前全是 error）；两态都要解析，
  // 否则「只有 warn」的那天会静默变成「没有 findings」。
  const findings = parseFindings(output)
  const partitioned = partitionFindings(findings, allowlist)

  out(
    `契约 lint（Spectral）：${findings.length} 个 finding —— ` +
      `${partitioned.allowed.length} 条在 allowlist，${partitioned.unexpected.length} 条未批准`,
  )

  if (partitioned.unusedKeys.length > 0) {
    line(
      'warning',
      `allowlist 有 ${partitioned.unusedKeys.length} 条没有命中任何 finding（描述补全后该删的残留？）—— ` +
        '它们只提示、不判红；删键是清理动作。',
    )
  }

  if (partitioned.unexpected.length === 0) return

  for (const finding of partitioned.unexpected) lineErr('violation', formatFinding(finding))
  lineErr(
    'violation',
    `修法：改 server 侧 controller / DTO 后重导 openapi.json；确实要放行的，把 ` +
      `\`${findingKey(partitioned.unexpected[0]!)}\` 形态的键加进 ${ALLOWLIST_FILE} 并在 reasons 里写清理由。`,
  )
  throw new ViolationError(`${partitioned.unexpected.length} 处未批准的契约 lint finding`)
}
