import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * SDK 红线静态扫描（source-only）：
 * 无 HTTP / 无 DOM / 无 wx / 无 Capacitor / 无 Node 运行时 import / 无 UI / 无存储 /
 * 无业务错误码 / 无端点 / 无 console / 无自动 retry/force；依赖仅 @walnut/contract。
 * 测试文件不在扫描范围（它们可以使用 node:crypto 做对拍）。
 */

const SRC_DIR = import.meta.dirname

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full))
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      files.push(full)
    }
  }
  return files
}

const files = sourceFiles(SRC_DIR)
const contents = files.map((file) => ({
  file: relative(SRC_DIR, file).replaceAll('\\', '/'),
  text: readFileSync(file, 'utf8'),
}))

describe('crypto-sdk red lines', () => {
  it('scans a non-trivial source set', () => {
    expect(files.length).toBeGreaterThanOrEqual(7)
    expect(contents.every((entry) => entry.text.length > 0)).toBe(true)
  })

  it('imports only relative modules and @walnut/contract/crypto-wire', () => {
    const allowed = new Set(['@walnut/contract/crypto-wire'])
    for (const { file, text } of contents) {
      const specifiers = Array.from(
        text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g),
        (match) => match[1] ?? '',
      )
      for (const specifier of specifiers) {
        if (specifier.startsWith('./')) continue
        expect(allowed.has(specifier), `${file} imports ${specifier}`).toBe(true)
      }
      expect(text, `${file} uses dynamic import`).not.toMatch(/import\s*\(/)
    }
  })

  it('has no DOM / wx / Capacitor / Node-runtime / storage / HTTP / UI globals', () => {
    const forbidden = [
      /\bwindow\b/,
      /\bdocument\b/,
      /\bnavigator\b/,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bindexedDB\b/,
      /\bXMLHttpRequest\b/,
      /\bfetch\s*\(/,
      /\bWebSocket\b/,
      /\bwx\./,
      /\bCapacitor\b/,
      /\bprocess\b/,
      /\bBuffer\b/,
      /\bconsole\s*\./,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\brequire\s*\(/,
      /\bnode:/,
      /\bapps\//,
      /\bpinia\b/i,
      /\bvue\b/i,
    ]
    for (const { file, text } of contents) {
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${file} matches ${pattern}`).toBe(false)
      }
    }
  })

  it('contains no business error codes, endpoints, retry/force policy', () => {
    const forbidden = [
      /\b40011\b/,
      /\b40012\b/,
      /\b40112\b/,
      /\b40113\b/,
      /\b40119\b/,
      /\/security\//,
      /\/sign\//,
      /\/auth\//,
      /\bretry\b/i,
      /\bforce\b/i,
      /\bResponseDecryptError\b/,
    ]
    for (const { file, text } of contents) {
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${file} matches ${pattern}`).toBe(false)
      }
    }
  })

  it('package manifest only depends on @walnut/contract and declares platform-any SDK', () => {
    const manifest = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      walnut?: { platform?: string; type?: string }
    }
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(['@walnut/contract'])
    expect(manifest.walnut?.platform).toBe('any')
    expect(manifest.walnut?.type).toBe('sdk')
  })
})
