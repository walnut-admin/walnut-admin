/**
 * `pnpm walnut lint:encoding` —— 文本编码完整性门禁（tracked ∪ untracked 未忽略）。
 *
 * 拦：非法 UTF-8 字节、UTF-8/UTF-16/UTF-32 BOM、文本里的 NUL、U+FFFD 字面量、典型 mojibake。
 * 不拦：正常中文与标点、emoji（另有 lint:emoji）、箭头 / 数学符号 / 版权符号、合法重音拉丁文。
 * 事故来源：PowerShell 管道 / 重定向把 UTF-8 当本地代码页（GBK 或 Latin-1/CP1252）读写。
 * 判据：GBK 乱码用高频特征字；Latin-1/CP1252 乱码用**字节往返**（能还原成合法 UTF-8 才算）。
 */
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

export type EncodingRule =
  | 'invalid-utf8'
  | 'bom-utf8'
  | 'bom-utf16'
  | 'bom-utf32'
  | 'nul-byte'
  | 'replacement-char'
  | 'mojibake-gbk'
  | 'mojibake-latin1'

export interface EncodingFinding {
  file: string
  rule: EncodingRule
  /** 1-based 行号 */
  line: number
  detail: string
}

export interface EncodingAllowEntry {
  /** 仓库相对文件路径；以 `/` 结尾表示目录前缀 */
  path: string
  /** 为什么不能改（冻结语料 / 有意保留的夹具）；空理由会被用例拦 */
  reason: string
  /** 只豁免这几条规则；缺省 = 全部 */
  rules?: readonly EncodingRule[]
}

/**
 * 例外登记表。**默认必须为空**：发现脏数据先修文件，不要往这里塞。
 * 只有冻结语料或有意演示乱码的夹具才允许登记，且必须写清「为什么不能改」。
 */
export const ENCODING_ALLOWLIST: readonly EncodingAllowEntry[] = []

/** 单文件上限：超过就跳过并显式报出来，不静默 */
export const MAX_FILE_BYTES = 4 * 1024 * 1024

/** 二进制后缀（不按文本解码）；其余文件按文本处理，出现 NUL 即报 */
export const BINARY_FILE_EXT =
  /\.(?:png|jpe?g|gif|webp|ico|bmp|avif|heic|mp[34]|m4[av]|wav|ogg|flac|webm|mov|avi|woff2?|ttf|otf|eot|pdf|zip|gz|br|jar|wasm|snap|exe|dll|so|dylib|node|class|db|sqlite|icns)$/i

export type BomKind = 'utf8' | 'utf16le' | 'utf16be' | 'utf32le' | 'utf32be'

const BOM_LABEL: Record<BomKind, string> = {
  utf8: 'UTF-8',
  utf16le: 'UTF-16LE',
  utf16be: 'UTF-16BE',
  utf32le: 'UTF-32LE',
  utf32be: 'UTF-32BE',
}

/** 只认文件开头的 BOM；UTF-16/32 先判（UTF-32LE 的前两字节与 UTF-16LE 相同） */
export function detectBom(bytes: Uint8Array): BomKind | null {
  if (bytes.length >= 4) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00)
      return 'utf32le'
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff)
      return 'utf32be'
  }
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf16le'
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf16be'
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return 'utf8'
  return null
}

/** 合法 UTF-8 序列的长度；非法返回 0（按 RFC 3629 校验，不依赖 TextDecoder 报错位置） */
export function utf8SequenceLength(bytes: Uint8Array, at: number): number {
  const b0 = bytes[at]!
  const cont = (i: number): boolean => i < bytes.length && (bytes[i]! & 0xc0) === 0x80
  if (b0 < 0x80) return 1
  if (b0 >= 0xc2 && b0 <= 0xdf) return cont(at + 1) ? 2 : 0
  if (b0 === 0xe0)
    return (bytes[at + 1] ?? 0) >= 0xa0 && (bytes[at + 1] ?? 0) <= 0xbf && cont(at + 2) ? 3 : 0
  if ((b0 >= 0xe1 && b0 <= 0xec) || (b0 >= 0xee && b0 <= 0xef))
    return cont(at + 1) && cont(at + 2) ? 3 : 0
  if (b0 === 0xed)
    return (bytes[at + 1] ?? 0) >= 0x80 && (bytes[at + 1] ?? 0) <= 0x9f && cont(at + 2) ? 3 : 0
  if (b0 === 0xf0)
    return (bytes[at + 1] ?? 0) >= 0x90 &&
      (bytes[at + 1] ?? 0) <= 0xbf &&
      cont(at + 2) &&
      cont(at + 3)
      ? 4
      : 0
  if (b0 >= 0xf1 && b0 <= 0xf3) return cont(at + 1) && cont(at + 2) && cont(at + 3) ? 4 : 0
  if (b0 === 0xf4)
    return (bytes[at + 1] ?? 0) >= 0x80 &&
      (bytes[at + 1] ?? 0) <= 0x8f &&
      cont(at + 2) &&
      cont(at + 3)
      ? 4
      : 0
  return 0
}

/** 挑出非法 UTF-8 位置（最多 5 处，够定位；修法见 main 的输出） */
export function findInvalidUtf8(bytes: Uint8Array): { offset: number; hex: string }[] {
  const found: { offset: number; hex: string }[] = []
  let i = 0
  while (i < bytes.length) {
    const len = utf8SequenceLength(bytes, i)
    if (len > 0) {
      i += len
      continue
    }
    found.push({
      offset: i,
      hex: Buffer.from(bytes.subarray(i, Math.min(i + 4, bytes.length))).toString('hex'),
    })
    if (found.length >= 5) break
    i += 1
  }
  return found
}

function lineAtByte(bytes: Uint8Array, offset: number): number {
  let lineNo = 1
  for (let i = 0; i < offset && i < bytes.length; i++) if (bytes[i] === 0x0a) lineNo += 1
  return lineNo
}

/**
 * GBK 乱码高频特征字（UTF-8 中文 / 标点被当 GBK 解出来的产物）。
 *
 * 只收正常简体中文里几乎不用的字（如 U+951B / U+9286 / U+9225）；「拷」「瑕」「斤」「€」
 * 这类正常词里的字刻意不收，宁可漏一个单字也不误伤正常文本。故意用转义写：源文件本身不能被这条门禁命中。
 */
export const GBK_MOJIBAKE =
  /[\u951B\u9286\u9225\u9227\u922B\u9428\u93C4\u6D93\u93C2\u6D60\u93C1\u93B4\u935C\u704F\u7F01\u93BB\u612E\u95C7\u6C2C\u7B09\u701B\u6769\u56E8\u6E61\u93B5\u9356\u6B78\u7E43\u9359\u5F7F\u6B91\u9410\u93C3\u9366\u9429\u935A\u9423\u9422\u9352\u9353\u934F\u9365\u7039\u7035\u6FC2\u95B2\u95AE\u942A\u9417\u741B\u7487\u59DD\u74A7\u93AF\u9470\u9473\u9477\u942B\u9358\u6FB6\u6D94\u6D5C\u6D63\u9357\u5BEE\u97EC\u6FE1\u7459\u95C8\u934A\u934B\u951F\u93B9]/g

/**
 * CP1252 0x80–0x9F 在 Unicode 里的映射（反查成字节用）。
 * 0xA0–0xFF 直接就是 Latin-1 字节；两档合起来才能还原「UTF-8 被当 Windows-1252 读」的乱码。
 */
const CP1252_BYTES: ReadonlyMap<number, number> = new Map([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
])

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })
/** 全 ASCII 行不可能有 U+FFFD / mojibake —— 大文件里绝大多数行都走这个快路径 */
const NON_ASCII = /[\u0080-\uFFFF]/

function latinByteOf(codePoint: number): number {
  if (codePoint >= 0x80 && codePoint <= 0xff) return codePoint
  return CP1252_BYTES.get(codePoint) ?? -1
}

export interface LatinMojibakeHit {
  index: number
  raw: string
  decoded: string
}

/**
 * 找「UTF-8 字节被按 Latin-1 / Windows-1252 解码」的片段：把连续的可映射字符还原成字节，
 * 若这些字节恰好是合法 UTF-8，就说明原文是乱码（如 `caf\u00C3\u00A9` → `café`）。
 * 合法的 `café` / `nôž` / `São Paulo` 还原后是非法 UTF-8，因此不会误报。
 */
export function findLatinMojibake(text: string): LatinMojibakeHit[] {
  const hits: LatinMojibakeHit[] = []
  let i = 0
  while (i < text.length) {
    const cp0 = text.codePointAt(i)!
    if (latinByteOf(cp0) < 0) {
      i += cp0 > 0xffff ? 2 : 1
      continue
    }
    let end = i
    const bytes: number[] = []
    while (end < text.length) {
      const cp = text.codePointAt(end)!
      const mapped = latinByteOf(cp)
      if (mapped < 0) break
      bytes.push(mapped)
      end += cp > 0xffff ? 2 : 1
    }
    if (bytes.length >= 2) {
      try {
        hits.push({
          index: i,
          raw: text.slice(i, end),
          decoded: UTF8_FATAL.decode(Uint8Array.from(bytes)),
        })
      } catch {
        // 还原不回合法 UTF-8 ⇒ 只是正常的重音字符组合，不报
      }
    }
    i = end
  }
  return hits
}

function excerpt(source: string): string {
  const trimmed = source.trim()
  return JSON.stringify(trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed)
}

/** 扫已解码文本：U+FFFD 字面量、GBK 乱码特征字、Latin-1/CP1252 往返乱码；逐行报 1-based 行号 */
export function scanEncodingText(text: string, file: string): EncodingFinding[] {
  const findings: EncodingFinding[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const source = lines[i]!
    if (!NON_ASCII.test(source)) continue
    const lineNo = i + 1
    if (source.includes('\uFFFD')) {
      findings.push({
        file,
        rule: 'replacement-char',
        line: lineNo,
        detail: `出现 U+FFFD 替换字符（原文 ${excerpt(source)}）`,
      })
    }
    GBK_MOJIBAKE.lastIndex = 0
    const gbk = [...new Set(source.match(GBK_MOJIBAKE) ?? [])]
    if (gbk.length > 0) {
      findings.push({
        file,
        rule: 'mojibake-gbk',
        line: lineNo,
        detail: `疑似 GBK 乱码特征字 ${gbk.join('')}（原文 ${excerpt(source)}）`,
      })
    }
    const latin = findLatinMojibake(source)
    if (latin.length > 0) {
      const first = latin[0]!
      findings.push({
        file,
        rule: 'mojibake-latin1',
        line: lineNo,
        detail: `疑似 Latin-1/CP1252 乱码 ${JSON.stringify(first.raw)} → 还原为 ${JSON.stringify(first.decoded)}`,
      })
    }
  }
  return findings
}

/** 扫一个文件的原始字节：BOM → NUL → UTF-8 合法性 → 文本规则（UTF-16/32 不再按 UTF-8 解） */
export function scanEncodingBytes(bytes: Uint8Array, file: string): EncodingFinding[] {
  const findings: EncodingFinding[] = []
  const bom = detectBom(bytes)
  if (bom !== null) {
    const rule: EncodingRule =
      bom === 'utf8' ? 'bom-utf8' : bom.startsWith('utf16') ? 'bom-utf16' : 'bom-utf32'
    findings.push({
      file,
      rule,
      line: 1,
      detail: `文件以 ${BOM_LABEL[bom]} BOM 开头（PowerShell 等工具的典型产物）；文本文件应是无 BOM 的 UTF-8`,
    })
    if (bom !== 'utf8') return findings
  }
  const body = bom === 'utf8' ? bytes.subarray(3) : bytes
  const nulAt = body.indexOf(0)
  if (nulAt !== -1) {
    findings.push({
      file,
      rule: 'nul-byte',
      line: lineAtByte(body, nulAt),
      detail: '文本文件里出现 NUL 字节：可能是无 BOM 的 UTF-16，或二进制内容混入文本',
    })
    return findings
  }
  // 快路径：合法 UTF-8 交给原生 decoder；只有失败时才逐字节定位（大文件里这是 30x 的差别）
  let text: string
  try {
    text = UTF8_FATAL.decode(body)
  } catch {
    for (const hit of findInvalidUtf8(body)) {
      findings.push({
        file,
        rule: 'invalid-utf8',
        line: lineAtByte(body, hit.offset),
        detail: `非法 UTF-8 字节 0x${hit.hex}（文件偏移 ${hit.offset + (bytes.length - body.length)}）`,
      })
    }
    return findings
  }
  findings.push(...scanEncodingText(text, file))
  return findings
}

/** 被 gitignore 之外的全部候选文件（tracked ∪ untracked），排序后返回仓库相对路径 */
export function listCandidateFiles(repoRoot: string): string[] {
  const stdout = execFileSync(
    'git',
    ['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  return stdout.split('\0').filter(Boolean).sort()
}

/** 路径是否命中 allowlist（支持目录前缀与按规则收窄） */
export function isAllowlisted(
  file: string,
  rule: EncodingRule,
  allowlist: readonly EncodingAllowEntry[] = ENCODING_ALLOWLIST,
): boolean {
  return allowlist.some(
    (entry) =>
      (file === entry.path || (entry.path.endsWith('/') && file.startsWith(entry.path))) &&
      (entry.rules === undefined || entry.rules.includes(rule)),
  )
}

export interface EncodingScanResult {
  findings: EncodingFinding[]
  /** 实际按文本读了几个文件 */
  scanned: number
  /** 按二进制后缀跳过的文件数（不读） */
  skippedBinary: number
  /** 因超过上限跳过的文件（相对路径；不静默） */
  skippedTooLarge: string[]
  /** allowlist 豁免掉的问题数 */
  allowlisted: number
  /** git 给出的候选文件总数 */
  total: number
}

/** 扫整个工作区（tracked ∪ untracked 未忽略；跳过二进制后缀与超大文件）；apply allowlist */
export function collectFindings(
  cwd: string = REPO_ROOT,
  allowlist: readonly EncodingAllowEntry[] = ENCODING_ALLOWLIST,
): EncodingScanResult {
  const all = listCandidateFiles(cwd)
  const findings: EncodingFinding[] = []
  const skippedTooLarge: string[] = []
  let scanned = 0
  let skippedBinary = 0
  let allowlisted = 0

  for (const rel of all) {
    if (BINARY_FILE_EXT.test(rel)) {
      skippedBinary += 1
      continue
    }
    const abs = join(cwd, rel)
    let size: number
    try {
      size = statSync(abs).size
    } catch {
      continue // 索引里有、盘上没了（刚删还没 add）—— 不当扫描面
    }
    if (size > MAX_FILE_BYTES) {
      skippedTooLarge.push(rel)
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = readFileSync(abs)
    } catch {
      continue
    }
    scanned += 1
    for (const finding of scanEncodingBytes(bytes, rel)) {
      if (isAllowlisted(rel, finding.rule, allowlist)) {
        allowlisted += 1
        continue
      }
      findings.push(finding)
    }
  }

  return { findings, scanned, skippedBinary, skippedTooLarge, allowlisted, total: all.length }
}

export function main(): void {
  let result: EncodingScanResult
  try {
    result = collectFindings()
  } catch (error) {
    throw new PreconditionError(
      `拿不到仓库文件清单（git ls-files 失败）：${error instanceof Error ? error.message : String(error)}`,
    )
  }

  out(
    `文本编码完整性检查：${result.scanned} / ${result.total} 个文件（tracked ∪ untracked 未忽略；二进制后缀跳过 ${result.skippedBinary} 个）`,
  )
  if (result.skippedTooLarge.length > 0) {
    lineErr(
      'warning',
      ` 跳过了 ${result.skippedTooLarge.length} 个超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB 的文件：${result.skippedTooLarge.join(', ')}`,
    )
  }
  if (result.allowlisted > 0) {
    out(
      ` allowlist 豁免了 ${result.allowlisted} 处（登记在 check-encoding.ts 的 ENCODING_ALLOWLIST）`,
    )
  }

  if (result.findings.length === 0) {
    line('ok', '没有编码损坏：合法 UTF-8，无 BOM / NUL / U+FFFD / 典型 mojibake。')
    return
  }

  for (const finding of result.findings.slice(0, 40)) {
    lineErr('violation', `${finding.file}:${finding.line} [${finding.rule}] ${finding.detail}`)
  }
  if (result.findings.length > 40) err(`… 另有 ${result.findings.length - 40} 处`)
  err(
    '\n这些形态通常来自 PowerShell 管道 / 重定向把 UTF-8 当本地代码页：中文会变成 GBK / Latin-1 乱码，',
  )
  err('emoji 或整份文件还可能变成 UTF-16。修法：用编辑工具或 Node（fs 按 UTF-8 读写）改回原文；')
  err(
    '不要用 PowerShell 的 `>` / `Out-File` 写中文文本。冻结语料确不能改时，登记 ENCODING_ALLOWLIST 并写明理由。',
  )
  throw new ViolationError(`文本编码有 ${result.findings.length} 处问题（明细见上）`)
}
