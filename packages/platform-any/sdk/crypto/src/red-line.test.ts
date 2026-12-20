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

function importedSpecifiers(text: string): string[] {
  return Array.from(
    text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g),
    (match) => match[1] ?? '',
  )
}

const PURE_JS_ENTRY = 'rsa-purejs.ts'
const PURE_JS_P256_ENTRY = 'p256-purejs.ts'
const P256_COMMON_ENTRY = 'p256-common.ts'

function isAllowedExternalImport(file: string, specifier: string): boolean {
  if (specifier === '@walnut/contract/crypto-wire') return true
  // node-rsa is allowed only in the explicit RSA pure-JS subpath entry.
  if (file === PURE_JS_ENTRY && specifier === 'node-rsa') return true
  // @noble/curves is allowed only in the explicit P-256 pure-JS subpath entry.
  if (file === PURE_JS_P256_ENTRY && specifier.startsWith('@noble/curves/')) return true
  // SHA-256 for the fingerprint rule (shared by both P-256 providers).
  if (
    (file === P256_COMMON_ENTRY || file === PURE_JS_P256_ENTRY) &&
    specifier === '@noble/hashes/sha2.js'
  ) {
    return true
  }
  return false
}

describe('crypto-sdk red lines', () => {
  it('scans a non-trivial source set', () => {
    expect(files.length).toBeGreaterThanOrEqual(7)
    expect(contents.every((entry) => entry.text.length > 0)).toBe(true)
  })

  it('imports only relative modules, @walnut/contract/crypto-wire and the explicit P-256 pure-JS entries', () => {
    for (const { file, text } of contents) {
      const specifiers = importedSpecifiers(text)
      for (const specifier of specifiers) {
        if (specifier.startsWith('./') || specifier.startsWith('../')) continue
        expect(isAllowedExternalImport(file, specifier), `${file} imports ${specifier}`).toBe(true)
      }
      expect(text, `${file} uses dynamic import`).not.toMatch(/import\s*\(/)
    }
  })

  it('keeps @noble/curves out of the WebCrypto / root entries and keeps @noble/hashes scoped to P-256', () => {
    const nobleCurveImporters = contents
      .filter(({ text }) => importedSpecifiers(text).some((s) => s.startsWith('@noble/curves/')))
      .map(({ file }) => file)
    expect(nobleCurveImporters).toEqual([PURE_JS_P256_ENTRY])

    const hashImporters = contents
      .filter(({ text }) => importedSpecifiers(text).includes('@noble/hashes/sha2.js'))
      .map(({ file }) => file)
      .sort()
    expect(hashImporters).toEqual([P256_COMMON_ENTRY, PURE_JS_P256_ENTRY].sort())

    for (const { file, text } of contents) {
      const specifiers = importedSpecifiers(text)
      if (['index.ts', 'iife.ts'].includes(file)) {
        expect(
          specifiers.some((s) => s.includes('p256')),
          `${file} must not statically export P-256 (keeps the main bundle unchanged)`,
        ).toBe(false)
      }
      if (file === 'p256.ts' || file === P256_COMMON_ENTRY || file === 'p256-types.ts') {
        expect(
          specifiers.some((s) => s.includes('p256-purejs') || s.startsWith('@noble/curves/')),
          `${file} must not import the pure-JS provider / noble curves`,
        ).toBe(false)
      }
    }
  })

  it('keeps node-rsa isolated in the explicit rsa-purejs subpath (not re-exported / auto-imported)', () => {
    const nodeRsaImporters = contents
      .filter(({ text }) => importedSpecifiers(text).includes('node-rsa'))
      .map(({ file }) => file)
    expect(nodeRsaImporters).toEqual([PURE_JS_ENTRY])

    const fallbackImporters = contents
      .filter(
        ({ file, text }) =>
          file !== PURE_JS_ENTRY &&
          importedSpecifiers(text).some((specifier) => specifier.includes('rsa-purejs')),
      )
      .map(({ file }) => file)
    expect(fallbackImporters).toEqual([])

    // The WebCrypto provider / public entry / IIFE entry must not reference
    // the fallback entry at all (import graph check above is complemented by
    // the bundle-level "main dist has no node-rsa" checks in verify-bundle).
    const entryFiles = contents.filter(({ file }) =>
      ['index.ts', 'iife.ts', 'rsa-provider.ts'].includes(file),
    )
    expect(entryFiles.length).toBe(3)
    for (const { file, text } of entryFiles) {
      expect(
        importedSpecifiers(text).some((s) => s.includes('rsa-purejs') || s === 'node-rsa'),
        `${file} must not import the fallback`,
      ).toBe(false)
    }
  })

  it('declares the rsa-purejs subpath and pins node-rsa via the workspace catalog', () => {
    const manifest = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8')) as {
      exports?: Record<string, Record<string, string>>
      dependencies?: Record<string, string>
    }
    const subpath = manifest.exports?.['./rsa-purejs']
    expect(subpath).toBeDefined()
    expect(subpath?.source).toBe('./src/rsa-purejs.ts')
    expect(subpath?.types).toBe('./src/rsa-purejs.ts')
    expect(subpath?.import).toBe('./dist/rsa-purejs/index.js')
    expect(subpath?.require).toBe('./dist/rsa-purejs/index.cjs')
    expect(manifest.dependencies?.['node-rsa']).toBe('catalog:')
    const workspace = readFileSync(
      join(SRC_DIR, '..', '..', '..', '..', '..', 'pnpm-workspace.yaml'),
      'utf8',
    )
    expect(workspace).toMatch(/^\s{2}node-rsa: 2\.1\.0$/m)
  })

  it('declares p256 / p256-purejs subpaths and pins @noble packages via the workspace catalog', () => {
    const manifest = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8')) as {
      exports?: Record<string, Record<string, string>>
      dependencies?: Record<string, string>
    }
    const web = manifest.exports?.['./p256']
    expect(web).toBeDefined()
    expect(web?.source).toBe('./src/p256.ts')
    expect(web?.types).toBe('./src/p256.ts')
    expect(web?.import).toBe('./dist/p256/index.js')
    expect(web?.require).toBe('./dist/p256/index.cjs')

    const pure = manifest.exports?.['./p256-purejs']
    expect(pure).toBeDefined()
    expect(pure?.source).toBe('./src/p256-purejs.ts')
    expect(pure?.types).toBe('./src/p256-purejs.ts')
    expect(pure?.import).toBe('./dist/p256-purejs/index.js')
    expect(pure?.require).toBe('./dist/p256-purejs/index.cjs')

    expect(manifest.dependencies?.['@noble/curves']).toBe('catalog:')
    expect(manifest.dependencies?.['@noble/hashes']).toBe('catalog:')

    const workspace = readFileSync(
      join(SRC_DIR, '..', '..', '..', '..', '..', 'pnpm-workspace.yaml'),
      'utf8',
    )
    expect(workspace).toMatch(/^\s{2}'@noble\/curves': 2\.5\.1$/m)
    expect(workspace).toMatch(/^\s{2}'@noble\/hashes': 2\.5\.1$/m)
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

  it('package manifest depends only on @walnut/contract + catalog node-rsa + the pinned noble P-256 stack, and declares platform-any SDK', () => {
    const manifest = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      walnut?: { platform?: string; type?: string }
    }
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      '@noble/curves',
      '@noble/hashes',
      '@walnut/contract',
      'node-rsa',
    ])
    expect(manifest.walnut?.platform).toBe('any')
    expect(manifest.walnut?.type).toBe('sdk')
  })
})
