/**
 * 只改 `pnpm-workspace.yaml` 里 catalog / overrides 的一条精确版本行（纯文本函数）。
 *
 * 为什么不用 YAML 重序列化：整份 workspace yaml 有数百条注释（安全理由、链路、验收标准），
 * 序列化器会改写格式 / 丢注释；这里只替换命中行里的版本 token，其余字节原样保留。
 */

import { PreconditionError } from '../lib/errors.ts'
import { isExactVersion } from './spec.ts'

export type MapSection = 'catalog' | 'overrides'

interface SectionBounds {
  start: number
  end: number
}

function unquote(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"')))
  )
    return value.slice(1, -1)
  return value
}

function findSection(lines: readonly string[], section: MapSection): SectionBounds | null {
  const start = lines.findIndex((line) => line === `${section}:` || line.startsWith(`${section}:`))
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!
    if (line !== '' && !line.startsWith('#') && !/^\s/.test(line)) {
      end = index
      break
    }
  }
  return { start, end }
}

/** 把 `section` 下 `key` 的精确版本改成 `nextVersion`；只动缩进两格的那一行，其余字节原样保留。 */
export function setMapEntryVersion(
  yamlText: string,
  section: MapSection,
  key: string,
  nextVersion: string,
): string {
  if (!isExactVersion(nextVersion))
    throw new PreconditionError(
      `目标版本 \`${nextVersion}\` 不是精确版本，拒绝写入 \`${section}\`。`,
    )

  const lines = yamlText.split('\n')
  const bounds = findSection(lines, section)
  if (bounds === null)
    throw new PreconditionError(`pnpm-workspace.yaml 里找不到顶层 \`${section}:\`。`)

  let hits = 0
  for (let index = bounds.start + 1; index < bounds.end; index++) {
    const line = lines[index]!
    if (!line.startsWith('  ') || line.startsWith('   ')) continue
    const body = line.slice(2)
    if (body === '' || body.startsWith('#')) continue
    // 手写找冒号（尊重引号）：避免正则把 key / 空白 / 注释互相回溯。
    let quote: string | null = null
    let colon = -1
    for (let cursor = 0; cursor < body.length; cursor++) {
      const char = body[cursor]!
      if (quote !== null) {
        if (char === quote) quote = null
        continue
      }
      if (char === "'" || char === '"') {
        quote = char
        continue
      }
      if (char === ':') {
        colon = cursor
        break
      }
    }
    if (colon <= 0) continue
    const keyText = unquote(body.slice(0, colon).trim())
    if (keyText !== key) continue
    hits++
    const afterColon = body.slice(colon + 1)
    let valueStart = 0
    while (valueStart < afterColon.length && /\s/.test(afterColon[valueStart]!)) valueStart++
    let valueEnd = valueStart
    while (valueEnd < afterColon.length && !/\s/.test(afterColon[valueEnd]!)) valueEnd++
    const current = afterColon.slice(valueStart, valueEnd)
    if (current === '')
      throw new PreconditionError(
        `\`${section}.${key}\` 的值不是单 token 精确版本，无法自动改写（请按手动流程处理）。`,
      )
    if (!isExactVersion(current))
      throw new PreconditionError(
        `\`${section}.${key}\` 当前值 \`${current}\` 不是普通精确版本（如 npm: 别名）；请按手动流程处理。`,
      )
    if (current === nextVersion)
      throw new PreconditionError(`\`${section}.${key}\` 已经是 ${nextVersion}，无需升级。`)
    lines[index] =
      `  ${body.slice(0, colon)}:${afterColon.slice(0, valueStart)}${nextVersion}${afterColon.slice(valueEnd)}`
  }

  if (hits === 0)
    throw new PreconditionError(
      `pnpm-workspace.yaml 的 \`${section}:\` 里找不到可编辑的精确条目 \`${key}\`（注意：带范围或空格的条目不会自动改）。`,
    )
  if (hits > 1)
    throw new PreconditionError(
      `pnpm-workspace.yaml 的 \`${section}:\` 里 \`${key}\` 出现了 ${hits} 次，拒绝猜测改哪一条。`,
    )
  return lines.join('\n')
}

export function setCatalogVersion(yamlText: string, name: string, nextVersion: string): string {
  return setMapEntryVersion(yamlText, 'catalog', name, nextVersion)
}

/** 同名 override 与原 catalog 值相等时（如 axios / zod），升级要把两处一起改。 */
export function setSameNameOverrideVersion(
  yamlText: string,
  name: string,
  nextVersion: string,
): string {
  return setMapEntryVersion(yamlText, 'overrides', name, nextVersion)
}
