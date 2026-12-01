/**
 * 架构 drift spec 的文本工具。
 *
 * C12 之后 server 侧只剩 `error-map.drift.spec.ts` 用剥注释（路由 parity / i18n parity
 * 已迁到 `tooling/scripts` 的 `contract:*` 命令族 —— 迁移判据见 D11：不 import server 运行时
 * 的 fs 型检查都住 tooling）。原先这份实现住在 `route-scan.ts`；扫描器随迁后把**唯一还需要的
 * 函数**留在这里，避免为一条 spec 保留整份扫描器（那会让「已迁走」变成两处都在）。
 *
 * 判据与原实现逐字一致：只剥 `//` 行注释与块注释，字符串 / 模板串内部的 `//` 与 `/*`
 * 原样保留（否则 `https://…` 这类字面量会被误删）。
 */

/** 剥离 `//` 行注释与块注释（字符串 / 模板串内部的 `//` 与 `/*` 原样保留）。 */
export function stripComments(text: string): string {
  let stripped = ''
  let quote: string | null = null

  for (let i = 0; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      stripped += char
      if (char === '\\') {
        stripped += text[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      stripped += char
      continue
    }

    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      stripped += '\n'
      continue
    }

    if (char === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      stripped += ' '
      continue
    }

    stripped += char
  }

  return stripped
}
