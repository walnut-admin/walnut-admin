/**
 * `check-encoding.ts` 的用例：字节级损坏、文本级乱码、误报面、allowlist，以及「未跟踪文件也会扫」。
 *
 * 所有损坏样本都用码点 / 字节数组构造 —— 测试源文件本身必须能通过这道门禁（不能含 mojibake 字面量）。
 */
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  BINARY_FILE_EXT,
  collectFindings,
  detectBom,
  ENCODING_ALLOWLIST,
  findInvalidUtf8,
  findLatinMojibake,
  isAllowlisted,
  listCandidateFiles,
  scanEncodingBytes,
  scanEncodingText,
} from '../check-encoding.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** 用码点拼 GBK 乱码样本，避免把乱码字面量写进源文件 */
function chars(...codePoints: number[]): string {
  return String.fromCodePoint(...codePoints)
}

const GBK_KUN = chars(0x951f, 0x65a4, 0x62f7) // 经典的三字 GBK 替换序列（码点见左）
const GBK_STEP_UP = `${chars(0x95c7)}${chars(0x20ac)}${chars(0x7455)}?sid` // 真实事故里的一小段
const LATIN_CAFE = `caf${chars(0xc3, 0xa9)}` // UTF-8 的 café 被当 Latin-1 读

describe('字节级损坏（BOM / NUL / 非法 UTF-8）', () => {
  it('四种 BOM 都认得出：UTF-8 / UTF-16LE / UTF-16BE / UTF-32', () => {
    expect(detectBom(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('utf8')
    expect(detectBom(Buffer.from([0xff, 0xfe, 0x61, 0x00]))).toBe('utf16le')
    expect(detectBom(Buffer.from([0xfe, 0xff, 0x00, 0x61]))).toBe('utf16be')
    expect(detectBom(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00]))).toBe('utf32le')
    expect(detectBom(Buffer.from('plain', 'utf8'))).toBeNull()
  })

  it('带 UTF-8 BOM 时报 bom-utf8，但不丢正文里的其他问题', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`ok\nbad ${chars(0xfffd)}\n`, 'utf8'),
    ])
    const findings = scanEncodingBytes(bytes, 'x.md')
    expect(findings.map((f) => `${f.rule}@${f.line}`)).toEqual(['bom-utf8@1', 'replacement-char@2'])
  })

  it('带 UTF-16 / UTF-32 BOM 时报对应规则并停止按 UTF-8 解读', () => {
    expect(
      scanEncodingBytes(Buffer.from([0xff, 0xfe, 0x61, 0x00]), 'a.md').map((f) => f.rule),
    ).toEqual(['bom-utf16'])
    expect(
      scanEncodingBytes(Buffer.from([0xfe, 0xff, 0x00, 0x61]), 'a.md').map((f) => f.rule),
    ).toEqual(['bom-utf16'])
    expect(
      scanEncodingBytes(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00]), 'a.md').map(
        (f) => f.rule,
      ),
    ).toEqual(['bom-utf32'])
  })

  it('非法 UTF-8 字节定位到行并给出十六进制片段；过短 / 代理区 / 过长编码都算非法', () => {
    const bytes = Buffer.concat([Buffer.from('a\nb\n', 'utf8'), Buffer.from([0xff, 0xfe])])
    expect(findInvalidUtf8(bytes).map((hit) => hit.offset)).toEqual([4, 5])
    const finding = scanEncodingBytes(bytes, 'x.ts')[0]!
    expect(finding.rule).toBe('invalid-utf8')
    expect(finding.line).toBe(3)
    expect(finding.detail).toContain('0xfffe')

    for (const bad of [
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xe2, 0x82],
      [0xf0, 0x9f, 0x98],
    ])
      expect(findInvalidUtf8(Uint8Array.from(bad)), JSON.stringify(bad)).not.toEqual([])

    // 看似像多字节开头但后面全是 ASCII 的「截断序列」也不能通过
    expect(findInvalidUtf8(Buffer.from('中文没问题 😀', 'utf8'))).toEqual([])
  })

  it('文本文件里的 NUL 字节报 nul-byte（无 BOM 的 UTF-16 / 二进制混入的形态）', () => {
    const findings = scanEncodingBytes(Buffer.from('abc\0def', 'utf8'), 'x.ts')
    expect(findings.map((f) => f.rule)).toEqual(['nul-byte'])
    expect(findings[0]!.line).toBe(1)
  })
})

describe('文本级损坏（U+FFFD 与 mojibake）', () => {
  it('字面量 U+FFFD：报 replacement-char 与行号', () => {
    const findings = scanEncodingText(`ok\nbad ${chars(0xfffd)} here\n`, 'x.ts')
    expect(findings.map((f) => `${f.rule}@${f.line}`)).toEqual(['replacement-char@2'])
  })

  it('识别 GBK 乱码：经典三字与真实事故片段都能命中', () => {
    const text = `ok\n${GBK_KUN}\nmarkVerified ${GBK_STEP_UP}\n`
    const findings = scanEncodingText(text, 'x.ts')
    expect(findings.map((f) => `${f.rule}@${f.line}`)).toEqual(['mojibake-gbk@2', 'mojibake-gbk@3'])
  })

  it('识别 Latin-1 / CP1252 乱码：round-trip 能还原的才报（含标题、引号、emoji 形态）', () => {
    const samples: [string, string][] = [
      [LATIN_CAFE, 'é'],
      [chars(0xe2, 0x20ac, 0x201d), '—'],
      [chars(0xef, 0xbf, 0xbd), '\uFFFD'],
      [chars(0xf0, 0x0178, 0x02dc, 0x20ac), '😀'],
      [chars(0xe5, 0x203a, 0xbd), '国'],
    ]
    for (const [raw, decoded] of samples) {
      const hits = findLatinMojibake(raw)
      expect(
        hits.map((h) => h.decoded),
        JSON.stringify(raw),
      ).toEqual([decoded])
    }
    expect(scanEncodingText(`${LATIN_CAFE}\n`, 'x.md').map((f) => f.rule)).toEqual([
      'mojibake-latin1',
    ])
    expect(scanEncodingText(`${chars(0xe2, 0x20ac, 0x201d)}\n`, 'x.ts')[0]!.detail).toContain(
      '还原为',
    )
  })

  it('不误伤：正常中文、标点、箭头 / 数学符号、版权符号、合法重音拉丁文与 emoji', () => {
    const valid = [
      '正常中文，中文标点；：「」（）——……',
      'A → B ⇒ C，≤ 5，× ÷ ± ≥ ≤',
      'Copyright © 2020 Walnut Admin. All Rights Reserved. ® ™ €',
      'café naïve São Paulo nôž l·l ä\u00A0',
      `emoji ${chars(0x1f680)} 与中文混排`,
      'C:\\Users\\tron\\AppData\\Local',
    ]
    for (const text of valid) {
      expect(scanEncodingText(text, 'x.md'), text).toEqual([])
      expect(scanEncodingBytes(Buffer.from(text, 'utf8'), 'x.md'), text).toEqual([])
    }
    expect(findLatinMojibake('nôž')).toEqual([])
    expect(findLatinMojibake('ä\u00A0')).toEqual([])
  })

  it('二进制后缀表：图片 / 字体 / 音视频 / 归档跳过，源码与文档不跳过', () => {
    for (const f of ['a.png', 'a.webp', 'a.woff2', 'a.mp4', 'a.wasm', 'a.pdf']) {
      expect(BINARY_FILE_EXT.test(f), f).toBe(true)
    }
    for (const f of ['a.ts', 'a.vue', 'a.md', 'a.yaml', 'Dockerfile', '.gitignore'])
      expect(BINARY_FILE_EXT.test(f), f).toBe(false)
  })
})

describe('allowlist', () => {
  it('目录前缀与按规则收窄都生效；未命中时照常报', () => {
    const allowlist = [
      { path: 'frozen/', reason: '冻结语料不能改' },
      { path: 'fixtures/x.ts', reason: '有意演示 mojibake', rules: ['mojibake-gbk'] as const },
    ]
    expect(isAllowlisted('frozen/a.md', 'mojibake-gbk', allowlist)).toBe(true)
    expect(isAllowlisted('frozen/sub/a.md', 'invalid-utf8', allowlist)).toBe(true)
    expect(isAllowlisted('fixtures/x.ts', 'mojibake-gbk', allowlist)).toBe(true)
    expect(isAllowlisted('fixtures/x.ts', 'replacement-char', allowlist)).toBe(false)
    expect(isAllowlisted('frozenish/a.md', 'mojibake-gbk', allowlist)).toBe(false)
  })

  it('整个临时仓库里 allowlist 真的会过滤 findings 并计数（默认不豁免）', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'walnut-encoding-'))
    roots.push(root)
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
    writeFileSync(path.join(root, 'bad.md'), `bad ${GBK_KUN}\n`, 'utf8')

    const raw = collectFindings(root)
    expect(raw.findings.map((f) => `${f.file}:${f.rule}`)).toEqual(['bad.md:mojibake-gbk'])
    expect(raw.allowlisted).toBe(0)

    const allowed = collectFindings(root, [{ path: 'bad.md', reason: '冻结语料不能改' }])
    expect(allowed.findings).toEqual([])
    expect(allowed.allowlisted).toBe(1)
  })

  it('allowlist 登记项的理由不许敷衍（默认表当前为空也要保持这个口径）', () => {
    for (const entry of ENCODING_ALLOWLIST) {
      expect(entry.reason.length, `${entry.path} 没写清为什么不能改`).toBeGreaterThan(10)
    }
  })
})

describe('全仓扫描（真实仓库）', () => {
  const result = collectFindings(REPO_ROOT)

  it('本仓当前没有编码损坏（有人写坏一条会先红）', () => {
    expect(result.findings.map((f) => `${f.file}:${f.line} [${f.rule}]`)).toEqual([])
  })

  it('扫描面覆盖 tracked 文本与常见非源码文件，不是空转', () => {
    expect(result.total).toBeGreaterThan(500)
    expect(result.scanned).toBeGreaterThan(500)
    expect(result.skippedBinary).toBeGreaterThan(50)
    const files = listCandidateFiles(REPO_ROOT)
    for (const expected of [
      'packages/platform-any/sdk/auth/src/step-up.test.ts',
      '.gitignore',
      '.github/workflows/ci.yml',
      'lefthook.yml',
      'pnpm-lock.yaml',
    ]) {
      expect(files, expected).toContain(expected)
    }
  })

  it('没有超过上限而被静默跳过的文件', () => {
    expect(result.skippedTooLarge).toEqual([])
  })

  it('未跟踪的新文件也会被扫到（门禁的价值在 push 之前）', () => {
    const rel = `.tmp-encoding-probe-${Date.now()}.ts`
    const abs = path.join(REPO_ROOT, rel)
    try {
      writeFileSync(abs, `export const broken = '${LATIN_CAFE}'\n`, 'utf8')
      const hit = collectFindings(REPO_ROOT).findings.filter((f) => f.file === rel)
      expect(hit, '未跟踪文件没被扫到 ⇒ ls-files --others 用错了').toHaveLength(1)
      expect(hit[0]!.rule).toBe('mojibake-latin1')
    } finally {
      rmSync(abs, { force: true })
    }
    expect(collectFindings(REPO_ROOT).findings).toEqual([])
  }, 30_000)
})
